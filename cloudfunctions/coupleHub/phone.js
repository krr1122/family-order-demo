'use strict'
const { createHmac, randomBytes } = require('crypto')
const PHONE_BINDINGS = 'bubu_phone_bindings'
const COOLDOWN_MS = 15_000
const NO_PROVIDER_PERMISSION = new Set([48001, 61004])

function readHmacKey(text) {
  if (typeof text !== 'string') return null
  if (/^[a-f0-9]{64}$/i.test(text)) return Buffer.from(text, 'hex')
  if (!/^[A-Za-z0-9+/]{43}=$/.test(text)) return null
  const key = Buffer.from(text, 'base64')
  return key.length === 32 && key.toString('base64') === text ? key : null
}

function decodeProvider(result, expectedAppId) {
  if (!result || typeof result !== 'object') return null
  const error = result.errCode ?? result.errcode
  if (error !== undefined && error !== 0 && error !== '0') return null
  const info = result.phoneInfo || result.phone_info
  if (!info || typeof info !== 'object') return null
  const watermark = info.watermark
  if (expectedAppId && watermark && watermark.appid && watermark.appid !== expectedAppId) return null
  const national = info.purePhoneNumber || info.pure_phone_number
  const rawCountry = info.countryCode ?? info.country_code
  const country = typeof rawCountry === 'number' ? String(rawCountry) : rawCountry
  if (typeof national !== 'string' || !/^[0-9]{5,14}$/.test(national) ||
    typeof country !== 'string' || !/^[1-9][0-9]{0,2}$/.test(country) || national.length + country.length > 15) return null
  return { national, country }
}

function createPhoneBindings({ db, env, now, check, withTransaction, fetchDoc, accountId, requestPhone }) {
  const key = readHmacKey(env && env.BUBU_PHONE_HMAC_KEY)
  const enabled = !!(env && env.BUBU_PHONE_BINDING === '1' && key && typeof requestPhone === 'function')
  const get = (dbRef, id) => fetchDoc(dbRef, PHONE_BINDINGS, id)
  const set = (dbRef, id, data) => dbRef.collection(PHONE_BINDINGS).doc(id).set({ data })
  function view(record) {
    const bound = !!(record && record.fingerprint && typeof record.masked === 'string')
    return { enabled, bound, masked: bound ? record.masked : '' }
  }
  async function bind(openId, code, context) {
    check(enabled, 'PHONE_DISABLED', '此小程序尚未开通手机号授权功能')
    check(typeof code === 'string' && /^[\x21-\x7e]{8,256}$/.test(code),
      'BAD_PHONE_CODE', '请从微信手机号授权按钮重新获取授权')
    const id = accountId(openId)
    const nonce = randomBytes(16).toString('hex')
    await withTransaction(async (tx) => {
      const previous = await get(tx, id)
      check(!previous || !(previous.nextAttemptAt > now()), 'PHONE_RETRY_LATER', '操作太频繁，请稍后再试')
      const current = previous && previous.fingerprint
        ? { masked: previous.masked, fingerprint: previous.fingerprint, boundAt: previous.boundAt }
        : {}
      await set(tx, id, { ...current, nonce, nextAttemptAt: now() + COOLDOWN_MS })
    })
    let response
    try {
      // Authorizing is a one-time, potentially metered request: never retry an ambiguous response.
      response = await requestPhone(code)
    } catch (error) {
      const providerCode = Number(error && (error.errCode ?? error.errcode ?? error.code))
      const unavailable = NO_PROVIDER_PERMISSION.has(providerCode)
      check(false, 'PHONE_AUTH_FAILED', unavailable
        ? '当前小程序未获得微信手机号接口权限，请检查认证和云函数配置'
        : '微信未能验证该授权，请确认后重新授权')
    }
    const parsed = decodeProvider(response, context && context.appId)
    const providerCode = Number(response && (response.errCode ?? response.errcode))
    check(parsed, 'PHONE_AUTH_FAILED', NO_PROVIDER_PERMISSION.has(providerCode)
      ? '当前小程序未获得微信手机号接口权限，请检查认证和云函数配置'
      : '微信未能验证该授权，请确认后重新授权')
    const { national, country } = parsed
    const masked = '+' + country + ' •••• ' + national.slice(-4)
    const fingerprint = createHmac('sha256', key)
      .update(JSON.stringify(['bubu-phone-v1', id, country, national])).digest('hex')
    return withTransaction(async (tx) => {
      const current = await get(tx, id)
      check(current && current.nonce === nonce, 'PHONE_REQUEST_CANCELLED', '该授权已取消，请重新操作')
      const record = { fingerprint, masked, boundAt: new Date(now()).toISOString(), nextAttemptAt: current.nextAttemptAt }
      await set(tx, id, record)
      return view(record)
    })
  }
  async function unbind(openId) {
    const id = accountId(openId)
    return withTransaction(async (tx) => {
      const previous = await get(tx, id)
      if (previous && previous.nextAttemptAt > now()) {
        // Preserve only the short rate-limit marker. Removing the nonce cancels an in-flight bind.
        await set(tx, id, { nextAttemptAt: previous.nextAttemptAt })
      } else if (previous) {
        await tx.collection(PHONE_BINDINGS).doc(id).remove()
      }
      return view(null)
    })
  }
  return {
    info: async (openId) => {
      try {
        return view(await get(db, accountId(openId)))
      } catch (err) {
        // Personal info remains usable if phone binding was never configured.
        const code = err && (err.errCode || err.code)
        if (!enabled && (code === -502005 || code === 'DATABASE_COLLECTION_NOT_EXIST')) return view(null)
        throw err
      }
    },
    bind,
    unbind
  }
}

module.exports = { createPhoneBindings, PHONE_BINDINGS }
