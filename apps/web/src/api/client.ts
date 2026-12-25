// Same-origin API client for the platform's /api routes. All DTOs passed
// through this module are JSON-stable and mirror docs/api/openapi.yaml; Go
// struct shapes never leak into the frontend.

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly detail?: string

  constructor(status: number, code: string, detail?: string) {
    super(detail ? `API ${status}: ${code} (${detail})` : `API ${status}: ${code}`)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    if (detail) this.detail = detail
  }
}

// Thrown when an API call is rejected with 401, i.e. the session is missing
// or has expired. The global session-expiry handler reacts to it.
export class UnauthorizedError extends ApiError {
  constructor() {
    super(401, 'unauthorized')
    this.name = 'UnauthorizedError'
  }
}

// Invoked once per 401 so the router can reset auth state and return the
// user to the login view. Registered by createAppRouter; null in isolation.
type UnauthorizedHandler = () => void

let unauthorizedHandler: UnauthorizedHandler | null = null

export function setOnUnauthorized(handler: UnauthorizedHandler | null) {
  unauthorizedHandler = handler
}

// ---------------------------------------------------------------------------
// CSRF transport
//
// The server enforces double-submit CSRF on every mutating request: the
// X-CSRF-Token header must equal the platform_csrf cookie. Making each call
// site pass the token is a contract that is silently broken the first time
// someone forgets it, so the token is injected here, at the single HTTP exit.
// get() and mutate() are the only entry points: a writer cannot forget the
// header, and the method type stops a mutating verb from taking the read path.
// ---------------------------------------------------------------------------

export type MutatingMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface UploadProgress {
  loaded: number
  total: number
  percent: number
}

export type UploadProgressCallback = (progress: UploadProgress) => void

const mutatingMethods: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function isMutating(method: string): boolean {
  return mutatingMethods.has(method.toUpperCase())
}

// CSRFProvider is the session store seen from the transport: a read of the
// current token plus a refresh that obtains a new one.
export interface CSRFProvider {
  get: () => string
  refresh: () => Promise<string>
}

let csrfProvider: CSRFProvider | null = null

// installCSRF wires the session store in as the token source. The composition
// root calls this so this module never imports the store (which would invert
// the layer dependency).
export function installCSRF(provider: CSRFProvider): void {
  csrfProvider = provider
}

function requireCSRFProvider(): CSRFProvider {
  if (!csrfProvider) {
    throw new Error('api client: installCSRF() must run before mutating requests')
  }
  return csrfProvider
}

// Only one refresh may be in flight: a burst of mutating calls holding a stale
// token must not stampede the session endpoint.
let refreshInFlight: Promise<string> | null = null

function refreshCSRFToken(): Promise<string> {
  const provider = requireCSRFProvider()
  if (!refreshInFlight) {
    refreshInFlight = provider.refresh().finally(() => {
      refreshInFlight = null
    })
  }
  return refreshInFlight
}

// ensureCSRFToken returns the token held by the store, bootstrapping it through
// one session request on first use (the token is unknown before the app has
// asked for the session).
async function ensureCSRFToken(): Promise<string> {
  const current = requireCSRFProvider().get()
  if (current) return current
  return refreshCSRFToken()
}

interface ExchangeResult {
  status: number
  payload: unknown
  parseError?: boolean
}

function logInvalidResponse(
  method: string,
  path: string,
  status: number,
  contentType: string,
  rawBody: string,
): void {
  console.warn('[api] invalid JSON response', {
    method,
    path,
    status,
    contentType,
    bodyLength: rawBody.length,
    bodyPreview: rawBody.slice(0, 120),
  })
}

function exchangeXHR(
  method: string,
  path: string,
  body: unknown,
  csrfToken: string,
  onUploadProgress: UploadProgressCallback,
): Promise<ExchangeResult> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest()
    xhr.open(method, `/api${path}`, true)

    const isFormData = typeof FormData !== 'undefined' && body instanceof FormData
    if (body !== undefined && !isFormData) {
      xhr.setRequestHeader('Content-Type', 'application/json')
    }
    if (csrfToken !== '') {
      xhr.setRequestHeader('X-CSRF-Token', csrfToken)
    }

    if (xhr.upload) {
      xhr.upload.onprogress = (event: ProgressEvent) => {
        if (event.lengthComputable && event.total > 0) {
          const percent = Math.min(100, Math.round((event.loaded / event.total) * 100))
          onUploadProgress({
            loaded: event.loaded,
            total: event.total,
            percent,
          })
        }
      }
    }

    xhr.onload = () => {
      if (xhr.status === 204 || xhr.status === 205) {
        resolve({ status: xhr.status, payload: undefined })
        return
      }
      let payload: unknown = null
      let parseError = false
      try {
        payload = JSON.parse(xhr.responseText)
      } catch {
        // A non-JSON or truncated body carries no error code; flag it so
        // unwrap() never hands null to callers as a successful 2xx DTO.
        parseError = true
        logInvalidResponse(
          method,
          `/api${path}`,
          xhr.status,
          xhr.getResponseHeader('content-type') || '',
          xhr.responseText,
        )
      }
      resolve({ status: xhr.status, payload, parseError })
    }

    xhr.onerror = () => {
      resolve({ status: xhr.status || 0, payload: null })
    }

    const payloadData = isFormData ? (body as FormData) : body !== undefined ? JSON.stringify(body) : null
    xhr.send(payloadData)
  })
}

// exchange performs one request and reads the body exactly once, so a retried
// request never has to reuse a consumed response.
async function exchange(
  method: string,
  path: string,
  body: unknown,
  csrfToken: string,
  onUploadProgress?: UploadProgressCallback,
): Promise<ExchangeResult> {
  if (onUploadProgress && typeof XMLHttpRequest !== 'undefined') {
    return exchangeXHR(method, path, body, csrfToken, onUploadProgress)
  }

  const headers: Record<string, string> = {}
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData
  if (body !== undefined && !isFormData) {
    headers['Content-Type'] = 'application/json'
  }
  if (csrfToken !== '') {
    headers['X-CSRF-Token'] = csrfToken
  }

  const response = await fetch(`/api${path}`, {
    method,
    headers,
    body: isFormData ? (body as FormData) : body !== undefined ? JSON.stringify(body) : undefined,
  })

  if (response.status === 204 || response.status === 205) {
    return { status: response.status, payload: undefined }
  }

  let payload: unknown = null
  let parseError = false
  const rawText = await response.text()
  try {
    payload = JSON.parse(rawText)
  } catch {
    // A non-JSON or truncated body carries no error code; flag it so
    // unwrap() never hands null to callers as a successful 2xx DTO.
    parseError = true
    logInvalidResponse(
      method,
      `/api${path}`,
      response.status,
      response.headers.get('content-type') || '',
      rawText,
    )
  }
  return { status: response.status, payload, parseError }
}

interface StructuredErrorPayload {
  code?: unknown
  detail?: unknown
  message?: unknown
  error?: unknown
}

function extractErrorCode(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const obj = payload as StructuredErrorPayload
  if (typeof obj.code === 'string' && obj.code.trim() !== '') {
    return obj.code.trim()
  }
  if (typeof obj.error === 'string' && obj.error.trim() !== '') {
    return obj.error.trim()
  }
  if (typeof obj.error === 'object' && obj.error !== null) {
    const nestedCode = (obj.error as { code?: unknown }).code
    if (typeof nestedCode === 'string' && nestedCode.trim() !== '') {
      return nestedCode.trim()
    }
  }
  return undefined
}

function errorDetail(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const obj = payload as StructuredErrorPayload
  if (typeof obj.detail === 'string' && obj.detail.trim() !== '') {
    return obj.detail.trim()
  }
  if (typeof obj.message === 'string' && obj.message.trim() !== '') {
    return obj.message.trim()
  }
  if (typeof obj.error === 'object' && obj.error !== null) {
    const nestedMsg = (obj.error as { message?: unknown }).message
    if (typeof nestedMsg === 'string' && nestedMsg.trim() !== '') {
      return nestedMsg.trim()
    }
  }
  return undefined
}

const csrfRejectionCodes = new Set(['csrf_mismatch', 'invalid_csrf_token'])

function isCSRFRejection(payload: unknown): boolean {
  const code = extractErrorCode(payload)
  return Boolean(code && csrfRejectionCodes.has(code))
}

interface SendOptions {
  body?: unknown
  csrfToken?: string
  // Set for endpoints whose 401 means "wrong password" rather than "session
  // expired" (login), so the global expiry handling does not fire.
  ignoreUnauthorized?: boolean
  // managed marks the request as sent through get()/mutate(): the transport
  // owns the CSRF token (bootstrap + one recovery attempt).
  managed?: boolean
  onUploadProgress?: UploadProgressCallback
}

function unwrap<T>(result: ExchangeResult, options: SendOptions): T {
  const { status, payload } = result

  // A 401 on a normal call means the session expired: notify the global
  // handler and report it as UnauthorizedError. A 401 on a login call
  // (ignoreUnauthorized) instead means bad credentials, so fall through and
  // map the server's error body (e.g. invalid_credentials) rather than
  // reporting a session-expiry.
  if (status === 401 && !options.ignoreUnauthorized) {
    unauthorizedHandler?.()
    throw new UnauthorizedError()
  }

  if (status >= 200 && status < 300) {
    if (result.parseError) {
      throw new ApiError(status, 'invalid_response')
    }
    return payload as T
  }

  const code =
    extractErrorCode(payload) ?? (status === 401 ? 'unauthorized' : 'unknown_error')
  throw new ApiError(status, code, errorDetail(payload))
}

async function send<T>(method: string, path: string, options: SendOptions = {}): Promise<T> {
  const mutating = isMutating(method)
  let token = options.csrfToken ?? ''
  if (mutating && options.managed && token === '') {
    token = await ensureCSRFToken()
  }

  let result = await exchange(method, path, options.body, token, options.onUploadProgress)

  // A stale token is a legitimate client state (cookie TTL, server restart, a
  // second tab). Recover silently once and only for a CSRF rejection: no other
  // 403 is ever retried.
  if (mutating && options.managed && result.status === 403 && isCSRFRejection(result.payload)) {
    token = await refreshCSRFToken()
    result = await exchange(method, path, options.body, token, options.onUploadProgress)
  }

  return unwrap<T>(result, options)
}

// get sends a safe (read-only) request. RequireCSRF lets these through, so no
// token is attached.
export function get<T>(path: string): Promise<T> {
  return send<T>('GET', path)
}

export interface MutateOptions {
  // Set for endpoints whose 401 means "wrong password" rather than "session
  // expired" (login).
  ignoreUnauthorized?: boolean
  onUploadProgress?: UploadProgressCallback
}

// mutate sends a state-changing request and attaches the CSRF token. The method
// type keeps read-only verbs off this path and mutating verbs off get().
export function mutate<T>(
  method: MutatingMethod,
  path: string,
  body?: unknown,
  options: MutateOptions = {},
): Promise<T> {
  return send<T>(method, path, {
    body,
    ignoreUnauthorized: options.ignoreUnauthorized,
    managed: true,
    onUploadProgress: options.onUploadProgress,
  })
}

// streamPost sends a mutating POST request that returns a streaming Response
// (e.g. SSE) while preserving the transport's CSRF token injection and 401/403
// handling.
export async function streamPost(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const sendOnce = async (token: string): Promise<Response> =>
    fetch(`/api${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': token,
      },
      body: JSON.stringify(body),
      signal,
    })

  let response = await sendOnce(await ensureCSRFToken())
  if (response.status === 403) {
    let payload: unknown = null
    try {
      payload = await response.clone().json()
    } catch {
      // Ignore non-JSON body.
    }
    if (isCSRFRejection(payload)) {
      response = await sendOnce(await refreshCSRFToken())
    }
  }
  if (response.status === 401) {
    unauthorizedHandler?.()
    throw new UnauthorizedError()
  }
  if (!response.ok) {
    let payload: unknown = null
    try {
      payload = await response.json()
    } catch {
      // Ignore non-JSON body.
    }
    const code = extractErrorCode(payload) ?? 'unknown_error'
    throw new ApiError(response.status, code, errorDetail(payload))
  }
  return response
}

const errorMessages: Record<string, string> = {
  invalid_request: '请求格式不正确。',
  invalid_credentials: '密码错误。',
  too_many_attempts: '尝试次数过多，请稍后再试。',
  unauthorized: '登录状态已失效，请重新登录。',
  invalid_csrf_token: '请求校验失败，请刷新页面后重试。',
  csrf_mismatch: '请求校验失败，请刷新页面后重试。',
  invalid_appearance: '外观配置不合法。',
  agent_disabled: '该 Agent 已在平台设置中停用，请先启用。',
  auto_detected: '已自动检测到该 Agent，无需手动填写路径。',
  invalid_path: '路径无效或不可执行。',
  invalid_service: '模型服务配置不合法。',
  invalid_model: '模型配置不合法。',
  service_not_found: '模型服务不存在。',
  model_not_found: '模型不存在。',
  model_conflict: '该服务下已存在相同的模型 ID。',
  upstream_unreachable: '无法连接到模型服务，请检查 API 地址。',
  upstream_error: '模型服务返回错误，请检查配置与 Key。',
  chat_not_found: '对话不存在或已删除。',
  chat_busy: '当前对话正在生成，请先停止或稍后再试。',
  message_not_found: '消息不存在或已删除。',
  message_not_editable: '只能编辑用户消息。',
  invalid_message: '消息不能为空。',
  invalid_title: '标题不能为空，且不能超过 120 个字符。',
  invalid_image: '图片格式、大小或数量不符合要求。',
  unsupported_image: '当前模型不支持图片输入，请更换模型或移除图片。',
  model_unavailable: '当前模型不可用，请到设置中检查模型状态或切换模型。',
  generation_timeout: '生成超时，可重新生成。',
  generation_interrupted: '生成被中断，可重新生成。',
  not_a_directory: '该路径不是目录。',
  path_conflict: '目标路径已存在。',
  project_not_found: '项目不存在。',
  invalid_upload_payload: '上传文件损坏或请求格式不正确。',
  missing_upload_file: '未找到待上传的文件。',
  open_file_failed: '打开上传文件失败。',
  // The opencode service is a third-party process the platform never starts on
  // its own, so every message about it points at the one place an operator can
  // act. These two strings are the product's wording, not a paraphrase.
  service_not_running: 'opencode service 未启动，请到平台设置 → Agent 检测并启动。',
  service_already_running: 'opencode service 已在运行。',
  service_unsupported: '该 Agent 后端不需要单独启动 service。',
  instance_start_failed: 'Agent 实例启动失败，请查看诊断信息。',
  unknown_backend: '未知的 Agent 后端。',
  model_list_failed: '读取 Agent 模型失败，请检查 Agent 状态后重试。',
  unsupported_capability: '当前 Agent 不支持该操作。',
  directory_missing: '目录已不存在。',
  invalid_target: '目标路径不合法。',
  project_not_authorized: '项目路径已失效或不可访问，请刷新后重试。',
  invalid_name: '名称不合法。',
  invalid_branch_name: '分支名称不合法。',
  invalid_commit_ref: 'Commit ID 格式不正确。',
  commit_not_found: '未找到指定的 Commit 提交。',
  not_a_git_repo: '该目录不是可用的 Git 仓库（可能不是仓库、主仓库已被移动或 git 拒给了访问），请检查项目目录后重试。',
  not_git_root: '项目目录是仓库的子目录，请注册仓库根目录后再创建工作树。',
  worktree_exists: '该分支或目录已作为工作树存在。',
  worktree_not_found: '工作树已不存在，请刷新后重试。',
  worktree_dirty: '工作树还有未提交的改动，提交或丢弃后才能移除。',
  git_operation_failed: 'Git 命令执行失败，请查看项目目录与分支状态后重试。',
  empty_commit_message: '提交信息不能为空。',
  file_not_found: '文件或目录已不存在，请刷新后重试。',
  path_escaped: '路径超出了项目范围。',
  confirmation_mismatch: '确认输入与项目名不一致。',
  instance_stop_failed: '项目的 Agent 实例未能全部停止，项目未被移除，请稍后重试。',
  inconsistent_state: '操作未能完成，状态可能不一致，请刷新后确认。',
  permission_expired: '该工具确认请求已过期（对方已处理或超时），列表已刷新。',
  form_expired: '该提问已过期（对方已处理或超时），列表已刷新。',
  server_error: '服务内部错误。',
  invalid_response: '服务端返回数据不完整或格式异常，请重试。',
  unknown_error: '发生未知错误。',
}

// Maps an API failure to a user-facing message. Prefers an explicit server
// detail message (e.g. git stderr for git_operation_failed) when provided,
// otherwise maps the stable error code.
export function describeApiError(error: unknown, fallback = '操作失败，请重试。'): string {
  if (error instanceof ApiError) {
    if (error.detail) {
      return error.detail
    }
    return errorMessages[error.code] ?? fallback
  }
  return fallback
}
