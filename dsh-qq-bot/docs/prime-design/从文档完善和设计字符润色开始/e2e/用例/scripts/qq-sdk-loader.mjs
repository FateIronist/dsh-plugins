// PDT e2e loader：把 '@tencent-connect/qqbot-nodejs' 裸说明符重定向到本地 fake 门面，
// 其余说明符交回默认解析。retain 真实 SDK 中间件 + 本插件真实代码（见 fake-qq-sdk.mjs）。
const FAKE_URL = new URL('./fake-qq-sdk.mjs', import.meta.url).href

export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@tencent-connect/qqbot-nodejs') {
    return { url: FAKE_URL, shortCircuit: true }
  }
  return nextResolve(specifier, context)
}
