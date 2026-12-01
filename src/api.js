const copy = {
  invalid_password: '密码有误，请再试一次。',
  too_many_attempts: '尝试次数较多，请稍后再试。',
  invalid_input: '请检查输入内容和长度。',
  not_found: '这条待办已删除或不存在。',
  login_required: '登录已过期，请重新登录。',
  invalid_origin: '请从 AI Inbox 的正式地址打开网页。',
  payload_too_large: '内容超过大小限制。',
  follow_up_exists: '这条待办已有下一步，请从详情打开它。',
  follow_up_not_pending: '这条待办的状态已变化，请刷新后重试。',
  analysis_unavailable: 'ChatGPT 订阅连接暂不可用。'
}

const base = new URL(import.meta.env.BASE_URL, window.location.href)
let session = ''

async function request(path, options = {}) {
  const { method = 'GET', value, signal } = options
  const headers = {}
  if (value !== undefined) headers['Content-Type'] = 'application/json'
  if (session) headers.Authorization = 'Bearer ' + session
  let response
  try {
    response = await fetch(new URL('api' + path, base), {
      method, signal, headers, credentials: 'same-origin', redirect: 'error',
      ...(value !== undefined ? { body: JSON.stringify(value) } : {})
    })
  } catch (error) {
    if (error.name === 'AbortError') throw error
    throw new Error('无法连接 AI Inbox，请稍后重试。')
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    if (response.status === 401) session = ''
    throw Object.assign(new Error(copy[data.error] ?? '服务暂时无法处理请求，请稍后重试。'), { status: response.status })
  }
  return response
}

export async function api(path, options = {}) {
  const response = await request(path, options)
  if (response.status === 204) return null
  const data = await response.json()
  if (path === '/login') session = data.session ?? ''
  if (path === '/logout') session = ''
  return data
}

export async function download(path, filename) {
  const response = await request(path)
  const href = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = href
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(href), 5000)
}
export async function fetchBlob(path, signal) {
  const response = await request(path, {signal})
  return response.blob()
}
