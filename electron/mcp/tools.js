// The MCP tools MyLecture offers to outside agents, and the resources they can
// read. Each tool validates its arguments (schema.js) and calls the Studio.
import { ASPECTS, RENDER_FORMATS, MAX_SCENES } from "./studio.js";
import { ToolError } from "./protocol.js";

const PROJECT_ID = { type: "string", pattern: "^[\\w-]{1,80}$", description: "Project id from create_project or list_projects." };
const SCENE = { type: "integer", minimum: 1, maximum: MAX_SCENES, description: "Scene number (1-based; scene N is the file indexN.html)." };
const THEME_ID = { type: "string", maxLength: 64, description: "Theme id from list_themes, or \"auto\" to let the author decide." };
const VOICE = {
  voiceEngine: { type: "string", enum: ["kokoro", "omnivoice", "system"], description: "Voice engine. Default: MyLecture's active neural engine (Kokoro or OmniVoice). Choose system explicitly for Windows voices." },
  voice: { type: "string", maxLength: 80, description: "Voice id for that engine (for Kokoro, e.g. af_heart, am_michael). Default: MyLecture's setting." },
  speed: { type: "number", minimum: 0.5, maximum: 2, description: "Narration speed. Default: MyLecture's setting." },
};
const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const LOOK = obj({
  background: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
  text: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
  muted: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
  accents: { type: "array", maxItems: 3, items: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" } },
  font: { type: "string", maxLength: 60 },
});

export const SERVER_INSTRUCTIONS = [
  "MyLecture turns scene HTML you write into narrated, animated videos (MP4 and more).",
  "Start with get_authoring_guide (the HTML video contract and scene rules) and list_themes.",
  "Then: create_project -> write_scene for each scene -> validate_project -> prepare_project (job; records narration) -> preview_frame -> render_video (job).",
  "Jobs run one at a time: poll get_job with waitSeconds until state is succeeded, failed or cancelled; failures list each scene's problem.",
  "Projects appear in the MyLecture app's Create tab, and rendered MP4s in its Library.",
  "App tools also manage themes, voice, speed and video defaults: list_voices/get_video_settings/configure_video. To clone a theme use inspect_theme_reference and save_theme yourself; do not start another AI agent.",
].join(" ");

export function createTools(studio) {
  return [
    {
      name: "get_authoring_guide",
      title: "Authoring guide",
      description: "Returns the full guide for writing MyLecture videos: workflow, scene HTML rules, media rules and the HTML video contract (v0.2). Pass a theme to include that theme's visual instructions. Read this before writing scenes.",
      annotations: { readOnlyHint: true },
      inputSchema: obj({
        aspect: { type: "string", enum: ASPECTS, description: "Aspect ratio of the video (default 16:9)." },
        theme: THEME_ID,
        teachingStyle: { type: "string", maxLength: 64, description: "Teaching style id from list_themes (teachingStyles), to include its rules." },
      }),
      handler: (a) => studio.guide(a),
    },
    {
      name: "list_themes",
      title: "List themes",
      description: "Lists the visual themes (built-in and the user's own, with their colors and font), teaching styles, aspect ratios and render formats.",
      annotations: { readOnlyHint: true },
      inputSchema: obj({}),
      handler: () => studio.catalog(),
    },
    {
      name: "get_theme",
      title: "Get theme",
      description: "Returns one theme: name, description, look (colors, font) and the exact authoring instructions MyLecture gives video authors for it.",
      annotations: { readOnlyHint: true },
      inputSchema: obj({ id: { ...THEME_ID, minLength: 1 } }, ["id"]),
      handler: ({ id }) => studio.theme(id),
    },
    {
      name: "save_theme",
      title: "Create or update a theme",
      description: "Creates a new user theme (omit id) or updates one (pass its id). Passing a built-in id saves an edited copy that overrides it. The theme appears in the MyLecture app too.",
      inputSchema: obj({
        id: { type: "string", maxLength: 64, description: "Existing theme id to update; omit to create a new theme." },
        name: { type: "string", minLength: 1, maxLength: 60 },
        description: { type: "string", maxLength: 160 },
        instructions: { type: "string", minLength: 1, maxLength: 50000, description: "Markdown instructions for authors: layout, typography, colors, motion style, do's and don'ts." },
        look: LOOK,
      }, ["name", "instructions"]),
      handler: (a) => studio.saveTheme(a),
    },
    {
      name: "delete_theme",
      title: "Delete or reset a theme",
      description: "Deletes a user theme, or resets an edited built-in theme to its original.",
      annotations: { destructiveHint: true },
      inputSchema: obj({ id: { type: "string", minLength: 1, maxLength: 64 } }, ["id"]),
      handler: ({ id }) => studio.deleteTheme(id),
    },
    {
      name: "list_projects",
      title: "List projects",
      description: "Lists MyLecture video projects (made by agents or in the app) with status, scene count and duration.",
      annotations: { readOnlyHint: true },
      inputSchema: obj({}),
      handler: () => ({ projects: studio.listProjects() }),
    },
    {
      name: "create_project",
      title: "Create project",
      description: "Creates a video project. Returns its id and workspace folder. Optionally pass the scenes' HTML right away (scene 1 first). The project shows up in the app's Create tab.",
      inputSchema: obj({
        title: { type: "string", minLength: 1, maxLength: 200 },
        description: { type: "string", maxLength: 2000 },
        aspect: { type: "string", enum: ASPECTS, description: "Default 16:9." },
        theme: THEME_ID,
        teachingStyle: { type: "string", maxLength: 64 },
        scenes: { type: "array", maxItems: MAX_SCENES, items: { type: "string", maxLength: 2_000_000 }, description: "Optional complete HTML documents, one per scene, in order." },
      }, ["title"]),
      handler: (a) => studio.createProject(a),
    },
    {
      name: "get_project",
      title: "Get project",
      description: "Returns a project's state: workspace folder, scenes (prepared or changed since), timing, media files, renders and whether it is ready to render.",
      annotations: { readOnlyHint: true },
      inputSchema: obj({ projectId: PROJECT_ID }, ["projectId"]),
      handler: ({ projectId }) => studio.project(projectId),
    },
    {
      name: "update_project",
      title: "Update project",
      description: "Changes a project's title, description, theme or background music (a file already in the project, e.g. media/music.mp3; empty string removes it). Music plays as-is under the narration.",
      inputSchema: obj({
        projectId: PROJECT_ID,
        title: { type: "string", maxLength: 200 },
        description: { type: "string", maxLength: 2000 },
        theme: THEME_ID,
        music: { type: "string", maxLength: 200 },
      }, ["projectId"]),
      handler: ({ projectId, ...rest }) => studio.updateProject(projectId, rest),
    },
    {
      name: "write_scene",
      title: "Write scene",
      description: "Writes (creates or replaces) one scene: a complete HTML document under the HTML video contract. Scenes are numbered 1..N without gaps; writing scene N+1 adds a scene.",
      inputSchema: obj({ projectId: PROJECT_ID, scene: SCENE, html: { type: "string", minLength: 1, maxLength: 2_000_000 } }, ["projectId", "scene", "html"]),
      handler: ({ projectId, scene, html }) => studio.writeScene(projectId, scene, html),
    },
    {
      name: "read_scene",
      title: "Read scene",
      description: "Returns one scene's current HTML.",
      annotations: { readOnlyHint: true },
      inputSchema: obj({ projectId: PROJECT_ID, scene: SCENE }, ["projectId", "scene"]),
      handler: ({ projectId, scene }) => studio.readScene(projectId, scene),
    },
    {
      name: "delete_scene",
      title: "Delete scene",
      description: "Deletes one scene; later scenes move up by one (scene 3 becomes scene 2).",
      annotations: { destructiveHint: true },
      inputSchema: obj({ projectId: PROJECT_ID, scene: SCENE }, ["projectId", "scene"]),
      handler: ({ projectId, scene }) => studio.deleteScene(projectId, scene),
    },
    {
      name: "import_asset",
      title: "Import media",
      description: "Copies a local file (image, video clip, music, font, data) into the project's media/ folder so scenes can reference it offline as media/<name>.",
      inputSchema: obj({
        projectId: PROJECT_ID,
        source: { type: "string", minLength: 1, maxLength: 1000, description: "Absolute path of the file on this computer." },
        name: { type: "string", maxLength: 100, description: "File name inside media/ (default: the source's name)." },
      }, ["projectId", "source"]),
      handler: ({ projectId, ...rest }) => studio.importAsset(projectId, rest),
    },
    {
      name: "validate_project",
      title: "Validate scenes",
      description: "Checks scenes against the HTML video contract with MyLecture's validator (it loads each scene in a browser). Returns each scene's report; fix every failure before preparing.",
      annotations: { readOnlyHint: true },
      inputSchema: obj({ projectId: PROJECT_ID, scenes: { type: "array", maxItems: MAX_SCENES, items: SCENE, description: "Scene numbers to check (default: all)." } }, ["projectId"]),
      handler: ({ projectId, scenes }) => studio.validate(projectId, { scenes }),
    },
    {
      name: "prepare_project",
      title: "Prepare (narrate) project",
      description: "Starts a job that validates every scene and records its narration with MyLecture's voice, so scenes get their real timing. Unchanged scenes are reused. Returns a jobId; poll get_job.",
      inputSchema: obj({ projectId: PROJECT_ID, ...VOICE }, ["projectId"]),
      handler: ({ projectId, ...voice }) => studio.prepare(projectId, voice),
    },
    {
      name: "render_video",
      title: "Render video",
      description: "Starts a render job (prepares changed scenes first). Formats: mp4 (video file), srt/vtt (captions). Output goes to MyLecture's videos folder unless outputDir is given. Fails if any scene fails, unless allowPartial is true. Returns a jobId; poll get_job for the output path.",
      inputSchema: obj({
        projectId: PROJECT_ID,
        format: { type: "string", enum: RENDER_FORMATS, description: "Default mp4." },
        height: { type: "integer", enum: [720, 1080], description: "MP4 resolution (short side). Default 1080." },
        fps: { type: "integer", minimum: 12, maximum: 60, description: "MP4 frame rate. Default 30." },
        captions: { type: "boolean", description: "Burn captions into the MP4. Default false." },
        watermark: { type: "boolean", description: "Show the Made with MyLecture · mylecture.ai badge. Default true." },
        outro: { type: "boolean", description: "Append the short MyLecture outro. Default true." },
        outputDir: { type: "string", maxLength: 1000, description: "Absolute folder for the output." },
        allowPartial: { type: "boolean", description: "Render the scenes that pass and skip failed ones. Default false." },
        ...VOICE,
      }, ["projectId"]),
      handler: ({ projectId, ...opts }) => studio.render(projectId, opts),
    },
    {
      name: "preview_frame",
      title: "Preview a frame",
      description: "Renders one frame of the prepared video as a PNG image, exactly as the export draws it. Choose a moment with time (seconds from the start) or scene + sceneTime. Optionally also save it to outputFile.",
      annotations: { readOnlyHint: true },
      inputSchema: obj({
        projectId: PROJECT_ID,
        time: { type: "number", minimum: 0 },
        scene: SCENE,
        sceneTime: { type: "number", minimum: 0, description: "Seconds into the scene (with scene)." },
        width: { type: "integer", minimum: 160, maximum: 1920, description: "Image width in pixels (default 960)." },
        outputFile: { type: "string", maxLength: 1000, description: "Absolute .png path to also save the frame to." },
      }, ["projectId"]),
      handler: ({ projectId, ...opts }) => studio.previewFrame(projectId, opts),
    },
    {
      name: "get_job",
      title: "Get job status",
      description: "Returns a job's state (queued, running, succeeded, failed, cancelled), phase, progress (0–1), recent log, and its result (output file, scene timing) or error. waitSeconds long-polls until the job finishes (max 60).",
      annotations: { readOnlyHint: true },
      inputSchema: obj({ jobId: { type: "string", minLength: 1, maxLength: 80 }, waitSeconds: { type: "number", minimum: 0, maximum: 60 } }, ["jobId"]),
      handler: async ({ jobId, waitSeconds = 0 }) => {
        const job = await studio.jobs.wait(jobId, waitSeconds * 1000);
        if (!job) throw new ToolError(`Job "${jobId}" not found (jobs are kept while this server runs).`);
        return job;
      },
    },
    {
      name: "cancel_job",
      title: "Cancel job",
      description: "Cancels a queued or running job.",
      inputSchema: obj({ jobId: { type: "string", minLength: 1, maxLength: 80 } }, ["jobId"]),
      handler: ({ jobId }) => {
        const job = studio.jobs.cancel(jobId);
        if (!job) throw new ToolError(`Job "${jobId}" not found.`);
        return job;
      },
    },
    {
      name: "list_jobs",
      title: "List jobs",
      description: "Lists this server's jobs, newest first.",
      annotations: { readOnlyHint: true },
      inputSchema: obj({}),
      handler: () => ({ jobs: studio.jobs.list() }),
    },
  ];
}

export function createResources(studio) {
  return [
    { uri: "mylecture://guide", name: "MyLecture authoring guide", description: "Workflow, scene rules and the HTML video contract.", mimeType: "text/markdown", read: () => studio.guide({}) },
    { uri: "mylecture://contract", name: "HTML video contract v0.2", description: "The contract every scene HTML file must satisfy.", mimeType: "text/markdown", read: () => studio.guide({}).split("## HTML video contract\n")[1] || "" },
  ];
}
