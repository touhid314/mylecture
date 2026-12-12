# MyLecture for agents

MyLecture's local MCP server lets an external agent author scene HTML, validate it against MyLecture's video contract, record narration, inspect frames, and export a video. It uses the same validator, voice engines, stage, timeline, and exporters as the desktop app. The external agent writes the script and visuals; these tools do not invoke another coding agent to generate them.

## Setup

From this repository, install dependencies with a current Node.js runtime and npm:

```sh
npm ci
node scripts/mcp.mjs
```

The server speaks newline-delimited MCP JSON-RPC on stdin/stdout. Diagnostics go to stderr and the profile's application log. It waits for a client; launching it in a terminal does not open the normal app UI. Closing client stdin shuts it down. Use the Node launcher on Windows: GUI Electron executables do not reliably preserve client stdin there. The launcher forwards stdio through a unique local named pipe (Windows) or Unix socket to the Electron host.

When client input closes, outstanding jobs are cancelled and responses already in progress are drained before exit (up to 60 seconds). The launcher preserves Electron's failure exit code. Signal or stdout-failure shutdown allows up to 15 seconds for cleanup before a forced stop; normal client EOF has a 120-second fallback. Operators can override the launcher deadlines with `MYLECTURE_MCP_SHUTDOWN_GRACE_MS` and `MYLECTURE_MCP_EOF_GRACE_MS`. A forced stop can leave temporary export files behind; normal cooperative cancellation cleans them up.

The source checkout needs Electron and `ffmpeg-static` installed with their runtime binaries. The process uses hidden/offscreen browser windows, rather than the main application window. Linux still needs a working graphical environment or virtual display for Electron; this is not a pure Node renderer. MP4 rendering uses the bundled FFmpeg binary. Kokoro and OmniVoice may download voice models on first use and need their existing runtime dependencies. Windows `system` narration uses installed Windows voices and works offline. The default engine is the app's active neural engine (Kokoro or OmniVoice); request `voiceEngine: "system"` explicitly for Windows system narration. Default voice and speed come from app settings; changes to those effective settings invalidate narration reuse on the next preparation. Pass explicit engine, voice, and speed values for repeatable automation.

An MCP client configuration (replace both absolute paths):

```json
{
  "mcpServers": {
    "mylecture": {
      "command": "C:/Program Files/nodejs/node.exe",
      "args": ["C:/src/mylecture-app/scripts/mcp.mjs"]
    }
  }
}
```

No working directory is required. To use an installed executable with this launcher, set `MYLECTURE_EXECUTABLE` to its absolute path. The installed build must contain this MCP implementation; older releases do not. Keep the launcher available locally. On macOS, point to the executable inside the application bundle, rather than the `.app` directory.

By default, the server uses the normal MyLecture profile: projects and saved themes are shared with the human app, and MP4 outputs appear in its Library. To isolate an automation session, add an environment setting to the client configuration:

```json
"env": {
  "MYLECTURE_PROFILE": "C:/mylecture-agent-profile"
}
```

The profile also contains voice settings and caches. Job status exists only for the current server process; project files and successful exports remain on disk. Avoid editing a project concurrently in two processes. Long jobs serialize within one server, but separate app/server processes do not share that queue.

## Agent workflow

The app's coding agents also receive the shared app tools automatically. These
connect to the running app through a private local pipe, so a tool change updates
the GUI immediately. GUI theme editing and voice/video selections call the same
validated operations; agents should use tools instead of changing settings files.

Use `list_voices`, `get_video_settings`, and `configure_video` to select voice,
narration speed, theme, aspect ratio, teaching style, and target length. These
are defaults for new scenes/videos. To re-record a completed project's existing
audio, use `change_project_voice` after generation has finished, or the normal
`prepare_project` workflow below. Selecting a theme does not rewrite existing HTML.

To clone a reference style, call `inspect_theme_reference` with one or two local
video paths or public video links and the user's optional request. It supplies
contact-sheet images, available narration, pacing, and the bundled MIT
[watch skill](https://github.com/bradautomates/claude-video). The calling agent
examines the evidence and uses `save_theme` to create the result itself; this tool
never starts another AI. The GUI's clone dialog uses the same evidence pipeline
with one selected model. The skill is pinned in `electron/vendor/watch/SOURCE.json`.
Its local downloader uses captions first when Python 3.10+ is available; the app's
existing downloader and speech recognizer support installations without Python.
Private, login-gated, or network-blocked links can fail: attach the saved video
instead. No browser cookies are borrowed automatically, and TLS verification
stays enabled. Missing narration is disclosed; an inaccessible cover image does
not establish a video's motion or narration style.

1. Call `get_authoring_guide` with the intended `aspect` and optional `theme`. Read the complete returned contract before authoring HTML. `list_themes` returns available theme/style IDs, aspect ratios, and export formats. `get_theme` returns a theme's visual rules.
2. Call `create_project` with a title and aspect (`16:9`, `9:16`, or `1:1`). Its `id` is the `projectId` used below. Supply complete scene HTML in the optional `scenes` array, or call `write_scene` for scenes 1, 2, and so on. Each file must end with `</html>`; follow all the guide's metadata, video-plan, narration, and deterministic rendering requirements. There is a limit of 60 scenes and 2 million characters per scene.
3. Use `import_asset` with an absolute local source path to copy media into the project. Reference its returned `media/name.ext` path in scene HTML. Prefer local assets for repeatable offline renders. `update_project` edits title, description, theme, and a background music path already inside the project. Selecting a theme supplies authoring instructions; it does not rewrite existing scene HTML.
4. Call `validate_project`. Inspect each scene report and fix failures with `write_scene`. The real browser contract validator runs here; accepting a file is not proof that it satisfies the contract.
5. Call `prepare_project`, optionally with `voiceEngine`, `voice`, and `speed`. Poll `get_job` using the returned `jobId` and `waitSeconds: 30` until `state` is `succeeded`, `failed`, or `cancelled`. Prepared scenes retain narration and timing when their HTML and voice options have not changed. Look at the result's `failures` even when preparation succeeds: a project can be partially prepared.
6. Call `preview_frame` with `time`, or `scene` and `sceneTime`. It returns a PNG MCP image plus timing information. Optional absolute `outputFile` also saves the PNG. After editing scenes, prepare again; otherwise preview shows the last prepared version with a stale-scene note.
7. Call `render_video` and poll its job. A successful result includes `file`, `format`, duration, scene count, and output size. MP4 uses the app's normal video folder unless an absolute `outputDir` is supplied. Formats are `mp4`, `srt`, and `vtt`; SRT/VTT are caption files.

For example, after authoring and validating a project, these are the `tools/call` parameter objects sent by a client:

```json
{"name":"prepare_project","arguments":{"projectId":"lec-example","voiceEngine":"system"}}
{"name":"get_job","arguments":{"jobId":"job-returned-by-prepare","waitSeconds":30}}
{"name":"preview_frame","arguments":{"projectId":"lec-example","scene":1,"sceneTime":1}}
{"name":"render_video","arguments":{"projectId":"lec-example","voiceEngine":"system","format":"mp4","height":720,"fps":24,"outputDir":"C:/videos/mylecture"}}
{"name":"get_job","arguments":{"jobId":"job-returned-by-render","waitSeconds":30}}
```

Use IDs returned by the server. Keep voice options consistent between prepare and render to reuse prepared narration. `render_video` prepares changed scenes automatically. It rejects incomplete videos by default; pass `allowPartial: true` only when intentionally exporting the successful scenes, and inspect `skippedScenes` in the result. Rendering options include MP4 height 720/1080, frame rate 12–60, and burned captions.

## Tools and resources

| Tools | Purpose |
| --- | --- |
| `get_authoring_guide`, `list_themes`, `get_theme` | Discover contract and visual authoring rules |
| `save_theme`, `delete_theme` | Save user themes, override built-ins, delete user themes or reset built-in overrides |
| `list_projects`, `create_project`, `get_project`, `update_project` | Manage ordinary Create projects |
| `write_scene`, `read_scene`, `delete_scene` | Edit scene HTML; deletion renumbers later scenes |
| `import_asset` | Copy a local file (maximum 500 MB) into project media |
| `validate_project`, `prepare_project` | Check scenes and record narration/timing |
| `preview_frame`, `render_video` | Inspect PNG frames and export |
| `get_job`, `list_jobs`, `cancel_job` | Inspect progress, results, failures, and cancellation |

`save_theme` accepts `name`, Markdown `instructions`, optional `description`, and a `look` containing hex colors (`background`, `text`, `muted`, up to three `accents`) and `font`. Omit `id` to create a user theme; supply its ID to edit it. Supplying a built-in ID saves an override; `delete_theme` resets that override. Theme storage is shared with the app's theme editor.

The read-only resources `mylecture://guide` and `mylecture://contract` expose the default guide and HTML contract. Protocol support includes initialization, ping, tools, and resources; it does not require an MCP SDK dependency inside the app.

## Failures and limits

Malformed tool arguments and operational errors return MCP `isError: true` with an actionable text message. Long-running job errors appear in `get_job.error`; per-scene validation/narration details are attached where available. A job can fail after creating partial files; use its successful `result.file` to identify a completed output. Cancellation is cooperative and can take until a voice operation or exporter reaches its next cancellation check. Jobs retain recent logs and a bounded completed history.

Cancelling a queued job is immediate: it becomes `cancelled`, waiting clients wake, and its project can be edited even while an unrelated job continues. Cancelling a running render remains cooperative; a file completed during cancellation is removed before it is added to the Library. Diagnostic logging failures do not stop the job queue.

This is a trusted local automation interface with the user's filesystem permissions. It can import local files, execute authored HTML in the existing scene sandbox, and write exports to requested absolute paths. It does not expose settings credentials as tools, require provider keys for authoring, offer HTTP transport, or implement remote authentication. Connect only trusted local clients and author trusted scene content.

HTML-page and contract-bundle exports are not exposed through MCP: the app's existing serializers do not preserve the current full-document HTML scenes and their assets. Use MP4 for a complete rendered video. The authoring contract is still available through the guide and resource tools.

## End-to-end smoke

The smoke client includes a complete two-cue example scene and drives the real production launcher through discovery, creation, deliberate invalid-scene rejection, narration, PNG preview, and export:

```sh
node scripts/mcp-smoke.mjs --voice-engine system --keep
```

Use `--voice-engine kokoro` on systems without Windows system narration (the model may need downloading). The default smoke profile is a fresh temporary directory. `--keep` preserves its project, preview, and output for inspection; without it the temporary profile is removed. Optional `--profile <absolute-folder>` chooses a profile explicitly. The script prints its retained paths and a success/failure result; a successful protocol handshake alone does not establish that video export works.

Unit checks covering malformed requests, stream framing, job failures/cancellation, project edits, validation/narration reuse, and exporter output handling:

```sh
node --test tests/mcp-protocol.test.js tests/mcp-jobs.test.js tests/mcp-studio.test.js tests/mcp-launcher.test.js
```

## Verified locally on 2026-11-16

On Windows, the final production Node launcher completed the real stdio workflow: browser validation, Windows system narration, PNG preview, and a 6.7-second MP4 (118314 bytes), followed by clean shutdown. An official MCP SDK client also initialized the real server and discovered all 20 tools. The normal app's direct smoke check passed in an isolated profile. The MCP tests pass (30 passed, one Windows signal test skipped), including real local-pipe response draining, queued cancellation, and launcher failure cleanup. These checks used the source checkout; packaged distribution, macOS, Linux, Kokoro, and OmniVoice were not exercised in this runtime smoke.

The final broader suite reported 310 passed, three failed, and one skipped. Remaining failures are the existing MP4 viewport test affected by Windows display scaling, the legacy `npx`-based GUI smoke wrapper (which does not capture `SMOKE_TEST_OK` here; direct app smoke passed), and archive cancellation (`stream.push() after EOF` instead of `AbortError`). The dedicated MCP launch forces display scale 1, and its actual MP4 export passed.
