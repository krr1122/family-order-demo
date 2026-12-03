'use strict'

const https = require('https')
const HOST = 'api.deepseek.com'
const PATH = '/chat/completions'
const MODEL = 'deepseek-flash'
const LIMIT = 64 * 1024
const TIMEOUT = 16000

// Provider use is optional and requires separate UI consent. No database context,
// partner profile, prior messages, tools or raw provider errors leave this layer.
function safeText(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (!text || [...text].length > 320) return ''
  if (/(?:[0-9][\s+().-]*){7}|[\w.-]+@[\w.-]+\.[a-z]{2,}|https?:\/\/|手机号|电话号码|身份证|家庭住址|支付密码|验证码|微信号|银行卡|病历|用药|诊断|过敏|(?:sk|rk|ak)-[a-z0-9_-]{12,}|api[ _-]?key|密钥|access[ _-]?token/i.test(text)) return ''
  return text
}

function requestCompletion(body, key) {
  return new Promise((resolve, reject) => {
    const request = https.request({
      hostname: HOST, path: PATH, method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key,
        'Content-Length': Buffer.byteLength(body) }
    }, (response) => {
      if (response.statusCode !== 200) {
        response.resume(); return reject(new Error('模型暂不可用或额度已用完'))
      }
      const chunks = []
      let bytes = 0
      response.on('data', (chunk) => {
        bytes += chunk.length
        if (bytes > LIMIT) request.destroy(new Error('模型输出过长'))
        else chunks.push(chunk)
      })
      response.on('error', () => reject(new Error('读不到模型响应')))
      response.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
        catch (_) { reject(new Error('读不到模型响应')) }
      })
    })
    const timer = setTimeout(() => request.destroy(new Error('模型响应超时')), TIMEOUT)
    request.once('close', () => clearTimeout(timer))
    request.on('error', () => reject(new Error('模型暂不可用')))
    request.end(body)
  })
}

function createDeepSeek(env = {}, transport = requestCompletion) {
  const key = env.BUBU_DEEPSEEK_API_KEY
  if (env.BUBU_DEEPSEEK_ENABLE !== '1' ||
      typeof key !== 'string' || !/^sk-[A-Za-z0-9_-]{16,253}$/.test(key)) return null
  return async (input) => {
    const current = safeText(input)
    if (!current) return ''
    const body = JSON.stringify({ model: MODEL, stream: false, max_tokens: 1024, reasoning_effort: 'low',
      thinking: { type: 'enabled' },
      messages: [
        { role: 'system', content: '你叫布布小助手，是他们两个人的厨房管家。用中文说人话，像熟悉的家里人：短、自然，先给有用的答案。普通做饭聊天可以顺嘴吐槽一句锅、菜、洗碗或做饭流程，不固定用梗；只吐槽事情，不挖苦任何人，不评判身材、食量、厨艺或感情。遇到安全问题、失败或用户不想开玩笑时认真直说。只答普通家常菜和厨房话题，中文不超过120字。你们家的说话习惯是先把事说清楚，再顺口问一句要不要换个口味或再搭一道；不要每句话都开玩笑，也不要假装自己尝过。不编造点过几次、私人口味、吃过的菜、今日安排、共同回忆或任何没给你的细节。你看不到用户和伴侣的资料、偏好、菜单、历史或订单，不能添加、提交、取消、保存任何实际内容，不能声称调用工具或操作成功。口味与做法有差异，不编造成分、过敏原、热量或营养事实。不确定就说不确定。若让你实际操作，请请对方用明确的菜名和餐次，交给小程序的订单功能。' },
        { role: 'user', content: current }
      ]
    })
    try {
      const answer = await transport(body, key)
      const choice = answer && answer.choices && answer.choices[0]
      if (!choice || (choice.finish_reason && choice.finish_reason !== 'stop')) return ''
      // Only final content is exposed; never send or persist reasoning_content.
      const value = choice.message && choice.message.content
      if (typeof value !== 'string' || !value.trim()) return ''
      // Never present the generative fallback as an actual order or preference write.
      const cleaned = value.trim()
      if (/(已|已经|成功)(?:为你|帮你|替你|给你|成功)?(?:下单|点单|取消|保存|记住|删除|加入)|(?:取消|下单|提交|删除)(?:[，,：:\s]*)(?:成功|完毕)/.test(cleaned)) return ''
      return [...cleaned].slice(0, 300).join('')
    } catch (_) {
      return ''
    }
  }
}

module.exports = { createDeepSeek, safeText, MODEL }
