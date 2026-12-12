// Shared app operations. Both renderer IPC and coding-agent MCP tools call
// this registry, so validation, persistence and change events stay identical.
import { validateArgs } from "./mcp/schema.js";

const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const id = { type: "string", minLength: 1, maxLength: 64 };
const hex = { type: "string", pattern: "^#[0-9a-fA-F]{6}$" };
const voice = {
  voiceEngine: { type: "string", enum: ["kokoro", "omnivoice", "system"] },
  voice: { type: "string", minLength: 1, maxLength: 100 },
  speed: { type: "number", minimum: 0.5, maximum: 2 },
};
export const APP_TOOL_NOTE = "You have MyLecture app tools (mylecture MCP). Use list_themes/get_theme/save_theme/delete_theme to create or edit themes, list_voices and configure_video for voice, speed, aspect, theme and teaching-style defaults. Use inspect_theme_reference to study a local video or video link yourself, then save_theme; do not invoke another AI to clone it. Call get_video_settings to check the result. Changing defaults does not re-record existing narration. Use change_project_voice after generation finishes to re-record a completed project. Use these tools instead of editing app settings files. Changes appear in the GUI.";

export function createAppTools({ catalog, getTheme, saveTheme, deleteTheme, listVoices, getSettings, saveSettings, inspectReference, cloneTheme, changeProjectVoice, onChanged = () => {} }) {
  const settings = () => {
    const s = getSettings();
    const engine = s.voiceEngine || "kokoro";
    return { theme: s.lgTheme || "auto", voiceEngine: engine, voice: engine === "omnivoice" ? s.omnivoiceVoice : engine === "system" ? s.systemVoice : s.voice, speed: s.voiceSpeed || 1, aspect: s.aspect || "16:9", teachingStyle: s.lgTeachingStyle || "auto", length: s.videoLength ?? 60 };
  };
  const changed = (kind, result) => { onChanged(kind); return result; };
  const checkVoice = (input) => {
    const current = settings();
    const engine = input.voiceEngine || current.voiceEngine;
    if (input.voice) {
      const voices = listVoices()[engine] || [];
      if (!voices.some(v => (Array.isArray(v) ? v[0] : typeof v === "string" ? v : v.id || v.name) === input.voice)) throw new Error(`Unknown ${engine} voice "${input.voice}". Call list_voices first.`);
    }
    return engine;
  };
  const tools = [
    { name: "list_themes", description: "List built-in and saved themes, teaching styles and available video formats.", inputSchema: obj({}), annotations: { readOnlyHint: true }, handler: () => catalog() },
    { name: "get_theme", description: "Read a theme's colors, font and full instructions before editing it.", inputSchema: obj({ id }, ["id"]), annotations: { readOnlyHint: true }, handler: ({ id }) => { const t = getTheme(id); if (!t) throw new Error("Theme not found. Call list_themes."); return t; } },
    { name: "save_theme", description: "Create a theme by omitting id, or edit an existing theme by passing its id. Built-in edits can be reset. The GUI uses this same operation.", inputSchema: obj({ id, name: { type: "string", minLength: 1, maxLength: 60 }, description: { type: "string", maxLength: 160 }, instructions: { type: "string", minLength: 1, maxLength: 50000 }, look: obj({ background: hex, text: hex, muted: hex, accents: { type: "array", minItems: 3, maxItems: 3, items: hex }, font: { type: "string", maxLength: 60 } }) }, ["name", "instructions"]), handler: a => changed("themes", saveTheme(a)) },
    { name: "delete_theme", description: "Delete a saved theme or reset an edited built-in theme.", inputSchema: obj({ id }, ["id"]), annotations: { destructiveHint: true }, handler: ({ id }) => changed("themes", deleteTheme(id)) },
    { name: "list_voices", description: "List available voice IDs by engine. Choose a returned ID with configure_video or change_project_voice.", inputSchema: obj({}), annotations: { readOnlyHint: true }, handler: () => listVoices() },
    { name: "get_video_settings", description: "Read voice, speed, theme, aspect, teaching style and length defaults. No account credentials are returned.", inputSchema: obj({}), annotations: { readOnlyHint: true }, handler: settings },
    { name: "configure_video", description: "Change defaults used for new scenes/videos: voice engine and ID, narration speed (0.5–2), theme, aspect, teaching style and target length. Does not re-record existing audio or restyle existing scene HTML.", inputSchema: obj({ ...voice, theme: id, aspect: { type: "string", enum: ["16:9", "9:16", "1:1"] }, teachingStyle: id, length: { type: "number", minimum: 0, maximum: 3600 } }), handler: a => {
      const engine = checkVoice(a);
      const c = catalog();
      if (a.theme && !c.themes.some(t => t.id === a.theme)) throw new Error("Unknown theme. Call list_themes first.");
      if (a.teachingStyle && !c.teachingStyles.some(t => t.id === a.teachingStyle)) throw new Error("Unknown teaching style. Call list_themes first.");
      const patch = {};
      for (const [from, to] of [["voiceEngine", "voiceEngine"], ["speed", "voiceSpeed"], ["theme", "lgTheme"], ["aspect", "aspect"], ["teachingStyle", "lgTeachingStyle"], ["length", "videoLength"]]) if (a[from] !== undefined) patch[to] = a[from];
      if (a.voice) patch[engine === "omnivoice" ? "omnivoiceVoice" : engine === "system" ? "systemVoice" : "voice"] = a.voice;
      if (a.length !== undefined) patch.videoLength = Math.round(a.length);
      saveSettings(patch);
      return changed("settings", settings());
    } },
    { name: "inspect_theme_reference", description: "Study 1–2 attached video paths or public video links, with an optional prompt. Returns contact sheet images, transcript/pacing and the watch skill path. You are the sole agent: inspect this evidence and call save_theme yourself. Does not launch another AI.", inputSchema: obj({ files: { type: "array", maxItems: 2, items: { type: "string", maxLength: 2000 } }, links: { type: "array", maxItems: 2, items: { type: "string", pattern: "^https?://", maxLength: 4000 } }, request: { type: "string", maxLength: 2000 } }), handler: a => inspectReference(a) },
    { name: "change_project_voice", description: "Re-record an existing completed video's narration with the chosen voice and speed. Use after generation finishes; waits for narration to complete. Visuals and spoken text are preserved.", inputSchema: obj({ projectId: id, ...voice }, ["projectId"]), handler: a => { checkVoice(a); return changeProjectVoice(a); } },
  ];
  return {
    tools,
    // GUI orchestration: one selected AI reads the same reference tool output.
    cloneTheme,
    async call(name, args = {}) {
      const tool = tools.find(t => t.name === name);
      if (!tool) throw new Error(`Unknown app tool: ${name}`);
      const problems = validateArgs(tool.inputSchema, args);
      if (problems.length) throw new Error(problems.join("; "));
      return tool.handler(args);
    },
  };
}
