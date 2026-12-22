// Workspace path normalisation shared by the API layer, the workspace dock store
// and the file features.
//
// A workspace path comes in two shapes and the shapes are *not* interchangeable:
//
//   * workspace-relative  — `src/App.vue`, addressed against the project/worktree root
//   * server-absolute     — `/tmp/agent_runs/demo.py`, `/root/.agent/brain/…/demo.html`,
//                           i.e. a file the agent produced outside the workspace
//
// The leading slash is the only signal the backend has to tell the two apart:
// `resolveProjectSafePath` checks `filepath.IsAbs` and only consults the external
// allowlist (`isAllowedExternalPath`) for absolute paths, while a relative path is
// joined onto the project root and fails with `file_not_found`. Trimming the leading
// slash anywhere on the way from a markdown `file:///…` link to the API call therefore
// silently turns an external file into a missing workspace file (a 404 in the preview
// panel). Keep it: normalise the shape, never downgrade it.

const WINDOWS_DRIVE = /^([A-Za-z]:)(\/.*)$/
const WINDOWS_DRIVE_ROOT = /^([A-Za-z]:)\/?$/

function segments(path: string): string {
  return path.split('/').filter(Boolean).join('/')
}

/**
 * True for a server-absolute path: a POSIX root (`/…`) or a Windows drive root
 * (`C:/…`). Such paths live outside the project/worktree scope by definition —
 * callers that resolve workspace-relative links must keep them as they are.
 */
export function isAbsoluteWorkspacePath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/')
  return normalized.startsWith('/') || WINDOWS_DRIVE_ROOT.test(normalized) || WINDOWS_DRIVE.test(normalized)
}

/**
 * Normalise separators and collapse duplicate slashes **without** dropping the leading
 * slash that marks a server-absolute path.
 *
 *   '/data/p/app/src/App.vue' -> '/data/p/app/src/App.vue'
 *   '//tmp//agent/demo.py'    -> '/tmp/agent/demo.py'
 *   'src//App.vue'            -> 'src/App.vue'
 *   'C:\\work\\demo.html'     -> 'C:/work/demo.html'
 *   'src/App.vue'             -> 'src/App.vue'
 */
export function normalizeWorkspacePath(path: string): string {
  const normalized = path.replace(/\\/g, '/')

  const drive = normalized.match(WINDOWS_DRIVE)
  if (drive) {
    const body = segments(drive[2] ?? '')
    return body ? `${drive[1]}/${body}` : `${drive[1]}/`
  }
  if (WINDOWS_DRIVE_ROOT.test(normalized)) {
    return `${normalized.replace(/\/+$/, '')}/`
  }

  const body = segments(normalized)
  if (normalized.startsWith('/')) {
    return body ? `/${body}` : '/'
  }
  return body
}
