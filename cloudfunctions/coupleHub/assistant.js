'use strict'
const { MODEL: MODEL_PROVIDER, safeText } = require('./deepseek')
const crypto = require('crypto')
const { recipeKey,verifyWeekSlot } = require('./week')
const { createAssistantMenu } = require('./assistant-menu')
const { SMART_TOOLS, validatedTool } = require('./assistant-tools')
const ASSISTANT_PREFS = 'bubu_assistant_prefs'
const ACTION_TTL = 5 * 60 * 1000
const MAX_PREFS = 40
const MAX_FUTURE = 30
const DAY = 86400000
const CANCEL_NEGATED = /(?:别|不要|不想|不必|不用)(?:你)?(?:帮我)?(?:取消|撤销|撤掉|退掉|删掉|删除)/
const MEAL_LABEL = { breakfast: '午餐', dinner: '晚餐' }
const CUISINE_LABEL = { home: '家常菜', staple: '主食', drink: '饮品', dessert: '甜点', snack: '小吃', fruit: '水果' }
const PANEL_LABEL = { today: '今日厨房', ranking: '菜品排行', shared_menu: '双人菜单', swap: '双人菜单',
  saved_meals: '收藏的搭配', ingredients: '食材与采购', cook_notes: '做菜备注', shopping: '采购清单' }
const HELP = '我是布布小助手，你们俩的厨房管家。试试「今天谁做饭」「今晚吃啥」「晚饭和昨天一样」，或者直接报菜名。我会先给你看清楚，再动你的订单。'

function chinaDate(ms) { return new Date(ms + 8 * 3600000).toISOString().slice(0, 10) }
function dateOffset(date, offset) { return new Date(Date.parse(date + 'T00:00:00Z') + offset * DAY).toISOString().slice(0, 10) }
function chinaDayStart(date) { return date + 'T00:00:00+08:00' }
function weekWindow(day) {
  const weekday = new Date(day + 'T00:00:00Z').getUTCDay()
  const monday = dateOffset(day, -((weekday + 6) % 7))
  return {
    monday,
    sunday: dateOffset(monday, 6),
    start: new Date(chinaDayStart(monday)).toISOString(),
    end: new Date(Date.parse(chinaDayStart(dateOffset(monday, 7))) - 1).toISOString()
  }
}
function normalizeName(name) {
  return String(name || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}
function mealCode(value) {
  if (value === 'breakfast' || value === 'lunch') return 'breakfast'
  return value === 'dinner' ? 'dinner' : null
}
function identifyMeal(text, fallback) {
  const lunch = /午餐|午饭|中午|中饭|明午|今午/.test(text)
  const dinner = /晚餐|晚饭|今晚|晚上|明晚/.test(text)
  if (lunch && dinner) return null
  return lunch ? 'breakfast' : dinner ? 'dinner' : mealCode(fallback)
}
function identifyDay(text, today) {
  const explicit = text.match(/(?<!\d)(\d{4}-\d{2}-\d{2})(?!\d)/)
  if (explicit) {
    const value = Date.parse(explicit[1] + 'T00:00:00Z')
    if (!Number.isFinite(value) || chinaDate(value) !== explicit[1]) return { error: '日期不正确，请用 YYYY-MM-DD。' }
    return { date: explicit[1], explicit: true }
  }
  if (/大后天/.test(text)) return { date: dateOffset(today, 3), explicit: true }
  if (/后天/.test(text)) return { date: dateOffset(today, 2), explicit: true }
  if (/明天|明早|明晚|明午/.test(text)) return { date: dateOffset(today, 1), explicit: true }
  if (/昨天|昨晚|昨日/.test(text) && !sameAsYesterday(text)) return { date: dateOffset(today, -1), explicit: true }
  if (/前天/.test(text)) return { date: dateOffset(today, -2), explicit: true }
  if (/今天|今日|今晚|今午/.test(text)) return { date: today, explicit: true }
  return { date: today, explicit: false }
}
function sameAsYesterday(text) { return /(?:跟|和|照|像)昨天(?:的?(?:午餐|午饭|晚餐|晚饭|那顿))?(?:一样|相同|来|照旧)|(?:昨天|昨日)(?:的?(?:午餐|午饭|晚餐|晚饭))?(?:一样|照旧|原样)|按(?:照)?昨天/.test(text) }

function savedMealRequest(text) {
  const saved = /^(?:布布[,:，： ]*)?(?:请|帮我)?(?:(今天|明天)?(午餐|午饭|晚餐|晚饭|今晚)?)?(?:按|照(?:着)?|复用)(?:一下)?\s*[「"“]?([^「」"“”？?。！!，,]{1,20}?)[」"”]?\s*(?:那桌来|来|搭配)?[。！!?？]*$/u.exec(text)
  const hasCommand = /(?:那桌来|来|搭配)[。！!?？]*$|^复用|复用[「"“]/u.test(text)
  if (!saved || !hasCommand || /^(?:昨天|昨日)(?:那顿|那桌)?$/.test(saved[3].trim())) return null
  return { name: saved[3].trim(), meal: saved[2] || '', tomorrow: saved[1] === '明天' }
}

function dishView(row) {
  return { id: row.logicalId || row._id, name: row.name }
}
function findMentions(menu, text) {
  const source = normalizeName(text)
  const candidates = menu.map((dish) => ({ dish, key: normalizeName(dish.name) }))
    .filter(({ key }) => !!key).sort((a,b) => b.key.length - a.key.length)
  const result = []
  const taken = []
  for (const { dish, key } of candidates) {
    const start = source.indexOf(key)
    if (start < 0 || taken.some((span) => start < span[1] && start + key.length > span[0])) continue
    result.push({ dish, start })
    taken.push([start, start + key.length])
  }
  return result.sort((a,b) => a.start - b.start).map(({ dish }) => dish)
}
function menuSearchQuery(text) {
  const clean = text.trim().replace(/[。！!?？]+$/, '').trim()
  const match = /^(?:布布(?:小助手)?[，,：:\s]*)?(?:(?:请|麻烦|帮我|给我)\s*)*(?:(?:在|从)?(?:共享)?(?:菜单|菜谱)(?:里|中)?\s*)?(搜(?:索|一下|一搜)?|查(?:找|询|一下|一查)?|找(?:一下|找)?)\s*[:：]?\s*(.+)$/.exec(clean)
  const term = (match ? match[2] : clean).replace(/^[「『“"]|[」』”"]$/g, '').trim()
  const key = normalizeName(term)
  if (key.length < (match ? 1 : 2) || key.length > (match ? 50 : 12) || !/^[\p{Script=Han}a-z0-9·-]+$/u.test(key)) return null
  const explicit = !!match && (/共享菜单|菜单|菜谱/.test(clean) ||
    (match[1].startsWith('搜') && !/订单|点单|餐次|做法/.test(key)))
  return { key, term, explicit }
}
function matchingMenuNames(menu, key) {
  const matches = menu.filter(dish => normalizeName(dish.name).includes(key))
  return matches.sort((a, b) => Number(normalizeName(b.name) === key) - Number(normalizeName(a.name) === key))
}
function cancelFollowUp(text) {
  const clean = text.replace(/[\s,，。!?！？]+/g, '')
  const order = '(?:我(?:的)?(?:订单|点单)|我(?:自己)?(?:刚才|刚刚|刚)?(?:点|下)的(?:那|这)?(?:一)?(?:笔|份)?(?:订单|单)|订单|点单|(?:刚才|刚刚|刚确认|刚下)(?:的)?(?:那笔|那份|那|这)?(?:一)?(?:单|订单)|(?:那|这)(?:一)?(?:单|笔|份(?:订单)?))'
  const cancel = '(?:取消|撤销|撤掉|退掉)'
  return new RegExp('^(?:(?:那就|那)?(?:帮我|给我|请)?' + cancel + '(?:掉)?(?:' + order + ')?|(?:把)?' + order + '(?:我)?(?:' + cancel + '|不想要了|不要了))(?:吧|吗|呀|了)?$').test(clean)
}
const CANCEL_SLOT = /^(?:(?:今天|今日|明天|后天|大后天|昨天|前天|\d{4}-\d{2}-\d{2})(?:的)?(?:午餐|午饭|中午|晚餐|晚饭|晚上)?|午餐|午饭|中午|晚餐|晚饭|晚上|今晚|今午|明晚|明午)(?:的)?(?:那(?:一)?单|订单|点单|单|那餐|这餐)?$/
function explicitCancelSlot(text) {
  const clean = text.replace(/[\s,，。!?！？]+/g, '')
  const match = /^(?:(?:布布(?:小助手)?|麻烦|请|帮我|给我|我想|我要|可以|能不能|把|先))*(?:取消|撤销|撤掉|退掉)(?:掉)?(.+?)(?:吧|吗|呀|啦|了)?$/.exec(clean)
  return match && CANCEL_SLOT.test(match[1])
}
function isCancel(text) { return /(?:帮我|我要|请|给我|想|能|可以)?(?:取消|撤销|撤掉|删掉|删除|退掉)(?:我(?:的)?|这[个份单]|搭档|对方|另一半|对象|今天|今日|明天|明晚|后天|午餐|午饭|晚餐|晚饭|今晚|\d{4}|订单|点单|下单|餐)/.test(text) }
function isAdd(text) {
  if (/不要(?:下单|点单|点菜|加菜)|别(?:下单|点单|点菜|加菜)|不想(?:下单|点单|点菜|加菜)|(?:取消|撤销|退掉|删除)/.test(text)) return false
  if (/点(?:心情|评|播|菜品资料)|下单记录|点单记录|我点过|昨天点了什么|什么好吃/.test(text)) return false
  return sameAsYesterday(text) || /^(?:我)?(?:今天|明天|后天|中午|今晚|明晚|午饭|晚饭|晚餐|午餐)?(?:想|要)吃/.test(text) || /^(?:来|给我来)(?:一份|份|个|道)/.test(text) || /下单|加菜|加上|加到|点(?:单|菜|[个份道些])|(?:^|帮我|给我|我要|想|我想|麻烦|饭|餐|中午|今晚|明晚|明午|今午|明天|后天)点|(?:今天|明天|后天|中午|今晚|晚饭|午饭|午餐|晚餐)(?:要|吃|来[一份个道])|(?:帮我|给我)(?:来|加)/.test(text)
}
function optionalLabel(s) {
  const clean = s.trim().replace(/^(?:菜[：:]?|是[：:]?|吃|喝)+/, '').replace(/(?:吧|呀|哦|啊|啦|了)$/u,'').trim()
  return clean && [...clean].length <= 36 && !/[\r\n\t<>]/.test(clean) ? clean : null
}
function labelsFrom(tail) {
  return [...new Set(tail.replace(/^[：:，,\s]+/,'').replace(/[。.!！?？]+$/,'').split(/[、,，;；]|和|以及/)
    .map(optionalLabel).filter(Boolean))].slice(0,8)
}
function recentEnough(x,start,end){ return typeof x === 'string' && x >= start && x <= end }

function createAssistant({
  db, withTransaction, time, now = Date.now, check, invalid, fetchDoc, recordKey, memberOf,
  memberName, accountId, collections, appendAssistantDishes, cancelAssistantOrder,
  orderFingerprint, getAssistantOrder, readDailyCook, getSavedMeal, assistantOptions = {}
}) {
  const hmacKey = typeof assistantOptions.hmacKey === 'string' && Buffer.byteLength(assistantOptions.hmacKey) >= 32 ? assistantOptions.hmacKey : null
  const model = assistantOptions.model
  const actionsAvailable = !!hmacKey && typeof appendAssistantDishes === 'function' && typeof cancelAssistantOrder === 'function'
  const modelAvailable = typeof model === 'function'
  const scope = (openId, member) => recordKey(member.pairId, 'assistantSubject', accountId(openId))
  const hmac = (encoded) => crypto.createHmac('sha256', hmacKey).update(encoded).digest('base64url')
  function proposal(kind, user, member, {date, mealType, dishes, orderId, fingerprint, confirmed,weekGuard}) {
    const current = now()
    const expiresAt = current + ACTION_TTL
    const nonce = crypto.randomBytes(16).toString('hex')
    const payload = { version:1, kind, scope:scope(user, member), day:chinaDate(current), date, mealType,
      expiresAt, nonce, ...(kind === 'add' ? { dishIds: dishes.map(d=>d.id),weekGuard } : { orderId, fingerprint }) }
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
    const token = body + '.' + hmac(body)
    return { kind, date, mealType, dishes, token, ...(kind === 'cancel' ? { orderId, confirmed: !!confirmed } : {}) }
  }
  function verifyToken(token, user, member) {
    check(actionsAvailable, 'ASSISTANT_ACTIONS_DISABLED', '暂未配置布布的点单操作。')
    const denied = () => check(false, 'INVALID_PROPOSAL', '这条确认已失效，请重新在聊天里发起操作。')
    if (typeof token !== 'string' || token.length > 8000 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)) denied()
    const [body, mac] = token.split('.')
    if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(hmac(body)))) denied()
    let payload
    try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) } catch (_) { denied() }
    const current = now()
    if (!payload || payload.version !== 1 || payload.scope !== scope(user, member) || payload.day !== chinaDate(current) ||
      !Number.isSafeInteger(payload.expiresAt) || payload.expiresAt <= current || payload.expiresAt > current+ACTION_TTL ||
      !/^[a-f0-9]{32}$/.test(payload.nonce) || !['add','cancel'].includes(payload.kind) ||
      !mealCode(payload.mealType) || !/^\d{4}-\d{2}-\d{2}$/.test(payload.date) || payload.date < payload.day ||
      payload.date > dateOffset(payload.day, MAX_FUTURE)) denied()
    return payload
  }
  async function rows(collection, filter, orderField = '_id', direction = 'asc', cap = 500) {
    const records = []
    while (records.length < cap) {
      const limit = Math.min(100, cap - records.length)
      let query = db.collection(collection).where(filter).orderBy(orderField, direction)
      if (orderField !== '_id') query = query.orderBy('_id', 'asc')
      const answer = await query.skip(records.length).limit(limit).get()
      const page = answer.data || []
      records.push(...page)
      if (page.length < limit) break
    }
    return records
  }
  async function menuFor(member) {
    const rowsForPair = await rows(collections.dishes, { pairId: member.pairId })
    return rowsForPair.filter((row) => row.isActive !== false && typeof row.name === 'string' && (row.logicalId || row._id))
  }
  const assistantMenu = createAssistantMenu({
    kitchen: assistantOptions.kitchen,
    loadMenu: async (openId) => menuFor(await memberOf(db, openId)),
    normalizeName, dishView
  })
  async function prefsRead(openId, handle = db) {
    return fetchDoc(handle, ASSISTANT_PREFS, accountId(openId))
  }
  async function prefsAction(openId, action, labels, kind) {
    return withTransaction(async (tx) => {
      const prior = await prefsRead(openId, tx)
      const records = Array.isArray(prior && prior.records) ? prior.records : []
      const keys = new Set((labels || []).map(normalizeName))
      const existing = records.filter((r) => !keys.has(normalizeName(r.label)))
      let next = action === 'clear' ? [] : existing
      if (action === 'remember') next = next.concat(labels.map(label => ({label, kind})))
      check(next.length <= MAX_PREFS, 'PREFS_LIMIT', '口味记忆已满，请先忘记几条。')
      const ref = tx.collection(ASSISTANT_PREFS).doc(accountId(openId))
      if (next.length) await ref.set({data:{ records:next,updatedAt:time() }})
      else if (prior) await ref.remove()
      return {removed:records.length-next.length}
    })
  }
  async function preferenceReply(text, openId) {
    if (/^(?:请|帮我)?(?:清除|清空|删除|忘掉)我(?:的|全部)?(?:口味|饮食)(?:记忆|偏好)?[。！!]?$/u.test(text)) {
      await prefsAction(openId,'clear')
      return '已清空你自己的口味记忆，不会影响另一位。'
    }
    const reminder = text.match(/^(?:请|帮我|请帮我|布布[，,\s]*)?记住[：:，,\s]*(?:我|我的口味是)[\s，,]*(?:(最?不喜欢|讨厌|不爱吃|不能吃|忌口)|(?:更?喜欢|爱吃|爱喝|偏爱))\s*(.+)$/u)
    if (reminder) {
      const labels = labelsFrom(reminder[2])
      if (!labels.length) return '请只写具体菜名，例如「记住我不喜欢香菜」。'
      await prefsAction(openId,'remember',labels,reminder[1]?'dislike':'like')
      return '记住啦：你' + (reminder[1] ? '不喜欢' : '喜欢') + labels.join('、') + '。这份记忆只有你能查询，想删除可以说「忘记我不喜欢香菜」。'
    }
    const erasure = text.match(/^(?:请|帮我|请帮我)?(?:忘记|忘掉|删除)(?:我(?:的)?)?(?:不喜欢|喜欢|讨厌|偏好)?\s*(.+)$/u)
    if (erasure && !isCancel(text) && !/订单|点单|午餐|晚餐/.test(erasure[1])) {
      const labels = labelsFrom(erasure[1])
      if (!labels.length) return '说一下要忘记的菜名，比如「忘记香菜」。'
      const {removed}=await prefsAction(openId,'remove',labels)
      return removed ? '已删除你的相关口味记忆。' : '你的口味记忆里没有这项。'
    }
    if (/^(?:我|告诉我我|看看我|查看我)(?:的)?(?:喜欢什么|不喜欢什么|口味(?:记忆|偏好)?|饮食偏好)/.test(text)) {
      const personal = await prefsRead(openId)
      const stored = Array.isArray(personal && personal.records) ? personal.records : []
      const names = (kind) => stored.filter(x=>x.kind===kind).map(x=>x.label).join('、') || '还没记过'
      return '仅你可查的口味记忆：\n喜欢：' + names('like') + '\n不喜欢：' + names('dislike') + '。'
    }
    if (/^.*记住/.test(text) && /喜欢|讨厌|口味|忌口/.test(text)) return '我只在你明确说「记住我喜欢……」或「记住我不喜欢……」时记录个人偏好。'
    return null
  }
  async function weekSummary(member, today, popular = false) {
    const w = weekWindow(today)
    const scoped = { pairId: member.pairId, createdAt: db.command.gte(w.start).and(db.command.lte(w.end)) }
    const [favorited, reviewed, partner] = await Promise.all([
      rows('bubu_favorites', scoped, 'createdAt','desc'),
      rows('bubu_moments', scoped, 'createdAt','desc'),
      member.peerId ? fetchDoc(db, collections.accounts, member.peerId) : null
    ])
    const partnerRole = member.role === 'cook' ? 'order' : 'cook'
    const tallies = new Map()
    const breakdown = [member.role,partnerRole].map((role)=>{
        const named = role === member.role ? member : partner && partner.pairId === member.pairId ? partner : null
        const latest = new Map()
        const evidence=favorited.filter(r=>r.actorMemberId===role && r.dishName && recentEnough(r.createdAt,w.start,w.end)).map(r=>({...r,liked:true}))
          .concat(reviewed.filter(r=>r.type==='review' && r.actorMemberId===role && r.dishName &&
            recentEnough(r.createdAt,w.start,w.end) && (r.rating>=4 || r.rating<=2)).map(r=>({...r,liked:r.rating>=4})))
          .sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)))
        for(const r of evidence){const k=r.dishId||r.dishName;if(!latest.has(k)) latest.set(k,r)}
        for (const [key, row] of latest) {
          if (!row.liked) continue
          const prior = tallies.get(key)
          tallies.set(key, { name: row.dishName, count: prior ? prior.count + 1 : 1 })
        }
        const dishes = (val) => [...latest.values()].filter(r=>r.liked===val).slice(0,12).map(r=>r.dishName).join('、') || '暂无记录'
        return memberName(named,role) + '：喜欢 ' + dishes(true) + '；低评 ' + dishes(false) + '。'
      }).join('\n')
    const ranked = [...tallies.values()].sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'zh'))
    const best = ranked.length ? ranked.filter(r=>r.count===ranked[0].count).slice(0,12)
      .map(r=>r.name+'（'+r.count+' 人）').join('、') : ''
    const popularText = popular ? (best?'本周最受欢迎：'+best+'。\n':'本周暂无可用于排名的正向记录。\n') : ''
    return '本周（中国时间 ' + w.monday + ' 至 ' + w.sunday + '）的情侣空间记录：\n' +
      popularText + breakdown + '\n按本周收藏、4–5 星及 1–2 星评价整理；没记录不代表不喜欢。'
  }
  async function getDayOrders(member,date,mealType) {
    const loaded = await rows(collections.orders, { pairId:member.pairId,date },'date','asc',200)
    return loaded.filter((x)=>mealCode(x.mealType)===mealType)
  }
  async function cancelRecent(event, text, member, openId, today) {
    const prior = event.cancelContext
    if (prior && Number.isFinite(prior.expiresAt) && prior.expiresAt > now() && prior.expiresAt <= now() + ACTION_TTL &&
        CANCEL_SLOT.test(text.replace(/[\s,，。!?！？]+/g, ''))) {
      return cancellation(text, member, openId, today, prior)
    }
    if (explicitCancelSlot(text)) return cancellation(text, member, openId, today)
    const recent = event.pendingOrderPreview === true || event.recentOrder
    if (!cancelFollowUp(text) && !(recent && /^(?:那就)?(?:不想要|不要|不用)了[。！？!?]*$/.test(text))) return null
    if (event.pendingOrderPreview === true) return { reply: '好呀，布布把刚才的点单预览收起来啦。' }
    if (!event.recentOrder) return cancellation(text, member, openId, today)
    if (!actionsAvailable) return { reply: '布布暂时准备不了取消，可以去点单页查看订单。' }
    const { id, date, mealType, createTime } = event.recentOrder
    const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && identifyDay(date, today)
    const changed = { reply: '刚才那单找不到了，可能已经取消。告诉布布你想取消哪天哪一餐，我再帮你查。' }
    if (typeof getAssistantOrder !== 'function' || typeof id !== 'string' || !id || typeof createTime !== 'string' || !createTime ||
        !day || day.error || date < today || date > dateOffset(today, MAX_FUTURE) || !mealCode(mealType)) return changed
    const { order, fingerprint } = await getAssistantOrder({ openId, pairId: member.pairId, date, mealType })
    if (!order || id !== order._id || createTime !== order.createTime ||
        !fingerprint || !Array.isArray(order.dishes) || !order.dishes.length) return changed
    const dishes = order.dishes.map(dish => ({ id: dish.dishId, name: dish.name }))
    return {
      cancelContext: { date, mealType: mealCode(mealType), expiresAt: now() + ACTION_TTL },
      reply: '好呀，布布找到刚才那笔' + MEAL_LABEL[mealCode(mealType)] + '啦。看看菜品，确认后就帮你取消～',
      proposal: proposal('cancel', openId, member, { date, mealType: mealCode(mealType), dishes, orderId: id, fingerprint, confirmed: order.confirmed })
    }
  }
  async function mealOrderNames(member, date, mealType) {
    const orders = await getDayOrders(member, date, mealType)
    const namesFor = (confirmed) => {
      const names = orders.filter(order => order.confirmed === confirmed)
        .flatMap(order => (order.dishes || []).map(dish => dish && dish.name))
      return [...new Set(names.filter(name => typeof name === 'string' && name))].slice(0, 10)
    }
    return { confirmedDishes: namesFor(true), pendingDishes: namesFor(false) }
  }

  async function cancellation(text, member, openId, today, prior = {}) {
    if (!actionsAvailable) return {reply:'布布的点单操作还没配置。可以到点单页手动操作。'}
    const inherited = typeof prior.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(prior.date)
      ? identifyDay(prior.date, today).date : null
    const day = identifyDay(text, today)
    if (day.error) return { reply: day.error }
    const mealType = identifyMeal(text, prior.mealType)
    const date = day.explicit ? day.date : inherited || (mealType ? today : null)
    const lastDay = dateOffset(today, MAX_FUTURE)
    if (date && (date < today || date > lastDay)) return {reply:'我只能帮你取消今天起 30 天内、由你发起的订单。'}
    if (/(?:搭档|对方|另一半|对象)的(?:点单|订单|午餐|晚餐)/.test(text)) return {reply:'我只能帮你取消你自己发起的订单。'}
    const range = date || db.command.gte(today).and(db.command.lte(lastDay))
    const ownOrders = date && mealType ? await getDayOrders(member, date, mealType)
      : await rows(collections.orders, { pairId: member.pairId, date: range }, 'date', 'asc', 200)
    const candidates = ownOrders.filter(o=>o.creatorOpenId===openId && mealCode(o.mealType) &&
      o.date>=today && o.date<=lastDay && (!date || o.date===date) &&
      (!mealType || mealCode(o.mealType)===mealType) && Array.isArray(o.dishes) && o.dishes.length)
      .sort((a,b)=>a.date.localeCompare(b.date) || (mealCode(a.mealType)==='breakfast'?-1:1))
    const picks=[]
    for(const row of candidates.slice(0,6)){
      const mealType=mealCode(row.mealType)
      let logicalId=row.logicalId
      let fingerprint=orderFingerprint && orderFingerprint(row)
      if ((!logicalId || !fingerprint) && getAssistantOrder) {
        const latest=await getAssistantOrder({openId,pairId:member.pairId,date:row.date,mealType})
        logicalId=latest.order && latest.order._id
        fingerprint=latest.fingerprint
      }
      if (!logicalId || !fingerprint) continue
      const dishes=row.dishes.map(d=>({id:d.dishId,name:d.name})).slice(0,20)
      picks.push(proposal('cancel',openId,member,{date:row.date,mealType,dishes,orderId:logicalId,fingerprint,confirmed:row.confirmed}))
    }
    const cancelContext = { date, mealType, expiresAt: now() + ACTION_TTL }
    if (!picks.length) return { reply: '布布没找到你在这段时间可以取消的订单。你也可以告诉我别的日期或餐次。', cancelContext }
    if (picks.length === 1 && (date || mealType)) {
      return { reply: '布布找到这笔订单啦。看一眼餐次和菜品，确认后就帮你取消～', proposal: picks[0], cancelContext }
    }
    return { reply: '布布把能取消的订单列出来啦。选好那一笔，再点确认取消。', cancelChoices: picks, cancelContext }
  }
  async function familiarDish(member, today, dishes) {
    // A confirmed order is a signal that a dish was ordered, not proof it was eaten or liked.
    const start = dateOffset(today, -27)
    const cap = 240
    try {
      if (!db.command || typeof db.command.gte !== 'function' || typeof db.command.lte !== 'function') return null
      const recent = await rows(collections.orders, {
        pairId: member.pairId,
        confirmed: true,
        date: db.command.gte(start).and(db.command.lte(today))
      }, 'date', 'desc', cap)
      if (recent.length >= cap) return null
      const byId = new Map(dishes.map(dish => [dish.id, new Set()]))
      for (const order of recent) {
        const meal = mealCode(order.mealType)
        if (!meal || order.confirmed !== true || order.pairId !== member.pairId ||
          typeof order.date !== 'string' || order.date < start || order.date > today) continue
        for (const dish of Array.isArray(order.dishes) ? order.dishes : []) {
          const times = dish && byId.get(dish.dishId)
          if (times) times.add(order.date + '|' + meal)
        }
      }
      return dishes.map(dish => ({ name: dish.name, count: byId.get(dish.id).size }))
        .filter(dish => dish.count >= 2).sort((a,b) => b.count - a.count)[0] || null
    } catch (_) {
      // Optional copy must not prevent the order preview from working.
      return null
    }
  }
  async function adding(text, member, openId, today, selectedMeal) {
    if (/不要|不加|不点|去掉|别点|别加|别放|排除|除了|不吃|不喜欢|不爱吃/u.test(text)) {
      return {reply:'这句话里有排除条件，我先不准备点单。请只列出你想点的菜名。'}
    }
    if (/或者|二选一|随便选|挑一个/.test(text)) return {reply:'我不替你选。挑好菜后把最终菜名发给我，再准备点单。'}
    if (!actionsAvailable) return {reply:'布布的点单操作还没配置。可以到点单页手动操作。'}
    const day = identifyDay(text,today)
    if (day.error) return {reply:day.error}
    if (day.date<today || day.date>dateOffset(today,MAX_FUTURE)) return {reply:'我只能帮你准备今天起 30 天内的点单。'}
    const assumption=/^(?:我)?(?:想|要)吃/.test(text) ? (new Date(now()+8*3600000).getUTCHours() < 14 ? 'breakfast' : 'dinner') : null
    const mealType=identifyMeal(text,selectedMeal||assumption)
    if (!mealType) return {reply:'你要点午餐还是晚餐？比如「今天午饭点番茄炒蛋」。'}
    const menu=await menuFor(member)
    let targets, skipped=[]
    if (sameAsYesterday(text)) {
      const yesterday=dateOffset(today,-1)
      const yesterdayOrders=(await getDayOrders(member,yesterday,mealType)).filter(o=>o.confirmed===true)
      if (!yesterdayOrders.length) return {reply:'昨天这一餐没有已确认的共享订单。你可以告诉我想点哪些菜。'}
      const index=new Map(menu.map(d=>[d.logicalId||d._id,d]))
      const ids=new Set()
      targets=[]
      for(const o of yesterdayOrders) for(const item of o.dishes||[]) {
        if(!item || ids.has(item.dishId))continue
        ids.add(item.dishId)
        if(index.has(item.dishId))targets.push(index.get(item.dishId))
        else if(typeof item.name==='string')skipped.push(item.name)
      }
      if (!targets.length) return {reply:'昨天这一餐的菜现在都不在共享菜单里，没有准备下单。'}
    } else {
      targets=findMentions(menu,text)
      if(!targets.length)return {reply:'共享菜单里没有找到你提到的菜。请发菜单上的完整菜名，我不会替你猜。'}
      if(targets.some(d => menu.filter(row => normalizeName(row.name) === normalizeName(d.name)).length > 1)) {
        return {reply:'菜单里有同名菜，我不确定是哪一份。请在菜单页直接选择。'}
      }
      const sections=text.split(/[、,，;；]|和|以及/)
      if (sections.length>1 && sections.some(s=>!findMentions(menu,s).length && /[\p{Script=Han}]{2}/u.test(s)
        && !/^(?:今天|明天|后天|午餐|晚餐|午饭|晚饭|中午|今晚|下单|谢谢|帮我)[。！\s]*$/.test(s.trim()))) {
        return {reply:'有些菜名没有匹配上。已找到：'+targets.map(x=>x.name).join('、')+'。请只把想点、且在菜单里的菜名再发一次。'}
      }
    }
    return prepareAdd(member, openId, today, day.date, mealType, targets, { repeat: sameAsYesterday(text), skipped })
  }
  async function prepareAdd(member, openId, today, date, mealType, targets, { repeat = false, skipped = [],weekGuard } = {}) {
    if (!actionsAvailable) return { reply: '布布暂时准备不了点单，可以先到点单页选菜。' }
    if(targets.length>8)return {reply:'一次请点不超过 8 道菜，我不会自动删减你的清单。'}
    const dishes=targets.map(dishView)
    const existing=getAssistantOrder ? await getAssistantOrder({openId,pairId:member.pairId,date,mealType}) : null
    if(existing && existing.order && existing.order.confirmed) return {reply:'你在这顿已经有已确认的订单。我不会替你改已确认的订单，请在点单页处理。'}
    const names = dishes.map(d=>d.name).join('、')
    const label = date === today ? '今天' : date === dateOffset(today,1) ? '明天' : date
    const meal = MEAL_LABEL[mealType]
    const pattern = await familiarDish(member,today,dishes)
    const social = pattern
      ? '「' + pattern.name + '」近四周点过 ' + pattern.count + ' 回，是厨房里的老熟人啦！'
      : '看一眼，合适就点确认～'
    const intro = repeat
      ? '好呀，' + label + meal + '照着昨天来：' + names + '。'
      : '好呀，布布把' + names + '放进' + label + meal + '待确认单啦。'
    const omitted = skipped.length ? '「' + skipped.join('、') + '」现在不在菜单里，我先没算进去。' : ''
    return { reply: intro + omitted + social,
      proposal:proposal('add',openId,member,{date,mealType,dishes,weekGuard})}
  }
  async function reuseSavedMeal(name, mealHint, day, openId, today) {
    const member = await memberOf(db, openId)
    if (!actionsAvailable) return {reply:'打开「收藏的搭配」，可以在那儿选好并加入草稿。'}
    const { item } = await getSavedMeal(name, openId)
    const mealType = identifyMeal(mealHint, item.mealType)
    const existing = await getAssistantOrder({ openId, pairId: member.pairId, date: day, mealType })
    if (existing.order && existing.order.confirmed) return {reply:'这餐已经有你的确认单，请到点单页处理。'}
    const dateLabel = day === today ? '今天' : '明天'
    return {
      reply: '已找到「' + item.name + '」。确认后，把这套搭配加入你' + dateLabel + '的' + MEAL_LABEL[mealType] + '草稿。',
      proposal: proposal('add', openId, member, { date: day, mealType, dishes: item.dishes })
    }
  }

  async function searchMenu(query, member) {
    const matches = matchingMenuNames(await menuFor(member), query.key)
    if (!matches.length) {
      return query.explicit ? { reply: '布布在共享菜单里没搜到含「' + query.term + '」的菜，可以换一个关键词。' } : null
    }
    return {
      reply: '布布找到了这些菜，点想吃的那道就能准备待确认单～',
      menuSearch: matches.map(dishView)
    }
  }

  async function prepareTable(event, openId) {
    const member = await memberOf(db, openId)
    const today = chinaDate(now())
    const ids = event.dishIds
    const meal = mealCode(event.mealType)
    invalid(Array.isArray(ids) && ids.length >= 1 && ids.length <= 2 &&
      ids.every(id => typeof id === 'string' && id.trim() && id.length <= 160) &&
      new Set(ids).size === ids.length && !!meal)
    const weekly=event.op==='prepareWeek'
    if(weekly)check(Array.from({length:7},(_,i)=>dateOffset(today,i)).includes(event.date),
      'BAD_DATE','请选今天起七天内的一餐。')
    else check(event.date === today, 'BAD_DATE', '日期已变，请重新配餐。')
    const available = new Map((await menuFor(member)).map(row => [row.logicalId || row._id, row]))
    const selected = ids.map(id => available.get(id))
    check(selected.every(Boolean), 'DISH_CHANGED', '这桌有菜已下架，请重新配餐。')
    if(weekly){
      check(Array.isArray(event.keys)&&selected.every((d,i)=>event.keys[i]===recipeKey(d)),
        'WEEK_CHANGED','这餐有菜谱变更，请重新配餐。')
      await verifyWeekSlot(db,{fetchDoc,recordKey,collections,check},member.pairId,event.weekRevision,event.date,meal,ids)
      const weekGuard={revision:event.weekRevision,keys:selected.map(recipeKey)}
      return prepareAdd(member,openId,today,event.date,meal,selected,{weekGuard})
    }
    const preview = await prepareAdd(member, openId, today, today, meal, selected)
    if (preview.proposal) preview.reply = '请核对今天的' + MEAL_LABEL[meal] + '和菜名。点确认才加入你的草稿。'
    return preview
  }

  async function prepareMenuPick(event, openId) {
    const member = await memberOf(db, openId)
    const { dishId } = event
    const mealType = mealCode(event.mealType)
    if (typeof dishId !== 'string' || !dishId || dishId.length > 160 || !mealType) return { reply: '请选好菜品和餐次。' }
    const dish = await fetchDoc(db, collections.dishes, recordKey(member.pairId, 'dishes', dishId))
    if (!dish || dish.pairId !== member.pairId || dish.isActive === false || typeof dish.name !== 'string') {
      return { reply: '这道菜现在点不到了，可以再搜一下共享菜单。' }
    }
    const today = chinaDate(now())
    return prepareAdd(member, openId, today, today, mealType, [dish])
  }

  async function describe(text, member, explicit = true) {
    const menu=await menuFor(member)
    const query = menuSearchQuery(text.replace(/^(?:介绍|看看|看下)(?:一下)?\s*/, '')
      .replace(/(?:的)?(?:食材|配料)[。！？!?]*$/, ''))
    const named = findMentions(menu,text)
    const mentioned = named.length ? named : query ? matchingMenuNames(menu, query.key) : []
    if(mentioned.length) return mentioned.slice(0,8).map((dish)=>{
      const ingredients=(Array.isArray(dish.ingredients)?dish.ingredients:[]).map(x=>typeof x==='string'?x:(x&&x.name)||'').filter(Boolean).slice(0,20)
      const desc=typeof dish.description==='string'?dish.description.trim().slice(0,240):''
      const category = Object.prototype.hasOwnProperty.call(CUISINE_LABEL,dish.cuisine) ? CUISINE_LABEL[dish.cuisine] : ''
      return '「'+dish.name+'」'+(desc?'：'+desc:category?'是菜单里的'+category+'，还没有填写介绍。':'还没有填写介绍。')+'\n食材：'+(ingredients.length?ingredients.join('、'):'菜单还没登记，我就不猜了。')
    }).join('\n\n')
    if(/新菜|上新|最近.*菜|新加/.test(text)) {
      const last=menu.filter(r=>typeof r.createTime==='string').sort((a,b)=>b.createTime.localeCompare(a.createTime)||String(a.name).localeCompare(String(b.name),'zh')).slice(0,5)
      return last.length?'最近录入菜单的菜：'+last.map(d=>d.name).join('、')+'。问我其中一道的食材，我会按菜单查。':'共享菜单还没有已录入的菜。'
    }
    return explicit ? '共享菜单没有找到这个菜名。可以发完整菜名，或问我「最近录入了哪些新菜」。' : null
  }
  async function householdReply(text, openId, today, selectedMeal) {
    const clean = text.replace(/^(?:布布(?:管家)?)[，,:：\s]+/, '').trim()
    const cook = /^(?:(今天|今日|明天|后天|今晚|晚上|今儿|明儿)(?:的)?[，,\s]*)?(?:是谁|谁)(?:来|负责|要|在)?(?:掌勺|做饭|下厨|做菜)[呀啊呢吗吧了。？！?!\s]*$/.exec(clean)
    if (cook && typeof readDailyCook === 'function') {
      const word = cook[1] || '今天'
      const offset = word === '明天' || word === '明儿' ? 1 : word === '后天' ? 2 : 0
      const date = dateOffset(today, offset)
      const { assignment } = await readDailyCook(openId, date)
      return assignment
        ? word + '是「' + assignment.displayName + '」掌勺。布布负责看菜单，大厨负责让锅响。'
        : word + '还没选谁做饭。锅已经就位，大厨还没签到。' + (offset === 0 ? '去首页就能选。' : '')
    }
    const tease = /^(?:帮我|给我们|来)?吐槽(?:一?下)?(?:我们(?:俩)?(?:的)?)?(今天|明天|后天|今晚)?(?:的)?(晚餐|晚饭|午餐|午饭)?(?:的)?(?:菜单|点单|订单|这顿)[呀啊呢吧。？！?!\s]*$/.exec(clean)
    const recap = /^(今天|明天|后天|今晚)?(?:的)?(晚餐|晚饭|午餐|午饭)?(?:都)?(?:点了|订了)(?:什么|哪些|啥)(?:菜)?[呀啊呢吗。？！?!\s]*$/.exec(clean)
    if (tease || recap) {
      const m = tease || recap
      const dayLabel = m[1] || '今天'
      const date = dateOffset(today, dayLabel==='明天' ? 1 : dayLabel==='后天' ? 2 : 0)
      const meal = identifyMeal(clean, selectedMeal || (tease ? 'dinner' : null))
      if (!meal) return '你想看午餐还是晚餐？'
      const mealName = dayLabel === '今晚' ? '今晚' : dayLabel + MEAL_LABEL[meal]
      const member = await memberOf(db,openId)
      const { confirmedDishes: names } = await mealOrderNames(member, date, meal)
      if (!names.length) return mealName + '还没有已确认的菜。' + (tease ? '锅比菜单先准备好了。' : '草稿不算已下单。')
      let text = mealName + '已确认：' + names.join('、') + '。'
      if (tease) text += names.length >= 4 ? '这阵容一排开，灶台得开个协调会。'
        : names.length === 1 ? '今天一菜独挑大梁，碗也少洗一个。' : '这家厨房人不多，菜倒排上了班。'
      return text
    }
    if (/^(?:你(?:用的?是|是|用的?)什么模型|你(?:用的|接入的)模型是什么|你是(?:deepseek|什么AI))[吗呀啊呢。？！?!\s]*$/i.test(clean)) {
      return modelAvailable ? '布布小助手的聪明模式用的是 DeepSeek V4.1 Flash。' : '我是布布小助手。当前使用厨房规则回答。'
    }
    if (/^(?:你是谁|你会什么|你能做什么|(?:你(?:能|可以|会)|请你|请)?(?:自我介绍(?:一下)?|介绍(?:一下)?(?:你)?自己)|管家(?:在吗|能做什么))[吗呀啊呢。？！?!\s]*$/.test(clean)) return HELP
    return null
  }

  async function kitchenRecordReply(args, text, openId, member, today, selectedMeal) {
    switch (args.topic) {
      case 'cook':
      case 'orders':
        return (await householdReply(args.request || text, openId, today, selectedMeal)) || '想查哪一天、哪一餐的厨房记录？'
      case 'week':
        return weekSummary(member, today, /受欢迎|好评最多/.test(text))
      case 'menu':
      case 'new_dishes':
        return describe(args.topic === 'new_dishes' ? '最近录入了哪些新菜' : args.request || text, member, true)
      case 'my_taste':
        return preferenceReply('我的口味偏好', openId)
      case 'remember_taste':
        if (/记住|忘记|忘掉|清除|清空|删除/.test(text) && /口味|饮食|喜欢|讨厌|爱吃|忌口/.test(text)) {
          return (await preferenceReply(text, openId)) || '告诉我你想记住或忘掉哪项口味。'
        }
        return '想记一条口味的话，可以明确告诉我「记住我喜欢……」或「记住我不喜欢……」。'
    }
  }

  async function smartOrder(args, openId, member, today, selectedMeal) {
    const request = args.request
    switch (args.operation) {
      case 'add':
        if (isAdd(request)) return adding(request, member, openId, today, selectedMeal)
        break
      case 'copy_yesterday':
        if (sameAsYesterday(request)) return adding(request, member, openId, today, selectedMeal)
        break
      case 'cancel':
        if (isCancel(request) && !CANCEL_NEGATED.test(request)) {
          return cancellation(request, member, openId, today)
        }
        break
      case 'reuse_saved': {
        const saved = savedMealRequest(request)
        if (saved && typeof getSavedMeal === 'function') {
          return reuseSavedMeal(saved.name, saved.meal, saved.tomorrow ? dateOffset(today, 1) : today, openId, today)
        }
        break
      }
    }
    return { reply: '再说一下要改哪一餐，以及要点的菜名或要复用的搭配，我先给你准备确认单。' }
  }

  function lookupIntent(args, text) {
    if (args.task === 'recommend') return { task: 'recommend' }
    const name = args.dishName || ''
    if (normalizeName(name) && name.length <= 50 && normalizeName(text).includes(normalizeName(name)) &&
        /加|放|录入|收录|创建|新增/.test(text) && /菜单|菜品库|菜谱/.test(text)) return { task: 'dish', name }
    return null
  }

  async function recentKitchenContext(raw, member, today) {
    if (!raw || !['recommendations', 'addedDish'].includes(raw.kind) || !Array.isArray(raw.dishIds)) return null
    const max = raw.kind === 'addedDish' ? 1 : 3
    const ids = raw.dishIds
    if (!ids.length || ids.length > max || new Set(ids).size !== ids.length ||
        ids.some(id => typeof id !== 'string' || !id.length || id.length > 160)) return null
    const dishes = await Promise.all(ids.map(async (id) => {
      const row = await fetchDoc(db, collections.dishes, recordKey(member.pairId, 'dishes', id))
      return row && row.pairId === member.pairId && row.isActive !== false && typeof row.name === 'string' ? row : null
    }))
    const date = typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date) ? identifyDay(raw.date, today).date : undefined
    return { kind: raw.kind, dishes, date, mealType: mealCode(raw.mealType) }
  }

  function acceptsOffer(text) {
    return /^(?:需要|要|好|好的|好呀|好啊|行|可以|可以呀|嗯|嗯嗯|就这样|安排吧|加吧)[。！？!?\s]*$/.test(text)
  }

  async function acceptedMealOffer(event, text, member, openId, today, selectedMeal) {
    if (!acceptsOffer(text) || !Array.isArray(event.turns)) return null
    const previous = event.turns[event.turns.length - 1]
    if (!previous || typeof previous.answer !== 'string' || previous.answer.length > 1600) return null
    const offer = previous.answer.trim().match(/[^。！!？?\n]+[？?]$/)?.[0]
    if (!offer || !/需要我|要不要|想让我|要我|我帮你/.test(offer) ||
        !/排进|排到|安排进|安排到|加进|加到|加入|放进|放到|放入/.test(offer) ||
        !/餐|点单|订单/.test(offer)) return null
    const menu = await menuFor(member)
    const named = findMentions(menu, offer)
    const refersToEarlierDish = /(?:它|这道菜|这份菜)(?:和|跟|与|一起|排|加|放|安排)/.test(offer)
    const earlier = refersToEarlierDish ? findMentions(menu, safeText(previous.question)) : []
    const mentioned = [...new Set([...earlier, ...named])]
    if (!mentioned.length || (refersToEarlierDish && earlier.length !== 1) ||
        mentioned.some(dish => menu.filter(row => normalizeName(row.name) === normalizeName(dish.name)).length !== 1)) {
      return { reply: '布布还没对上刚才要加的菜。告诉我是哪一道，我再和别的菜一起准备～' }
    }
    const day = identifyDay(offer, today)
    if (day.error) return { reply: day.error }
    const mealType = identifyMeal(offer, selectedMeal)
    if (!mealType) return { reply: '这几道想排进午餐还是晚餐呀？' }
    if (day.date < today || day.date > dateOffset(today, MAX_FUTURE)) {
      return { reply: '告诉布布想安排哪天吧，可以准备今天起 30 天内的点单。' }
    }
    const needsSides = /别的菜|其他(?:几道)?菜|再搭|搭配(?:点|些|几道|一道)/.test(offer)
    if (needsSides && mentioned.length === 1 && event.kitchenConsent === true && typeof assistantOptions.kitchen === 'function') {
      return { lookup: { task: 'recommend', orderTogether: { dishIds: [dishView(mentioned[0]).id], date: day.date, mealType } } }
    }
    const result = await prepareAdd(member, openId, today, day.date, mealType, mentioned)
    if (needsSides && result.proposal) result.reply += '布布先把这道菜留好，其他搭配还可以再选。'
    return result
  }

  async function prepareFollowUp(text, context, member, openId, today, selectedMeal) {
    const dateOrMeal = /大后天|后天|明天|今天|今日|明晚|明午|今午|今晚|午餐|午饭|中午|中饭|晚餐|晚饭|晚上|\d{4}-\d{2}-\d{2}/g
    const savedName = context?.kind === 'addedDish' ? normalizeName(context.dishes[0]?.name) : ''
    const normalized = normalizeName(text)
    const selectionText = savedName ? normalized.replace(savedName, '它') : text
    const request = selectionText.replace(dateOrMeal, '').replace(/[\s,，。!！?？]+/g, '')
    const excluded = /^(?:(?:那|就|今[天晚]|明[天晚]|午[餐饭]|晚[餐饭])[，,\s]*)*除了(.+?)(?:以外|之外)?[，,\s]*(?:别的|剩下的?|其余的?|其它的?|其他的?)?(?:我)?(?:都|全都|全部)(?:要|点|来|加上)[\s。!！?？]*$/.exec(text)
    const mealRequest = excluded ? text.replace(excluded[1], '') : selectionText
    const all = /^(?:那|就)?(?:(?:刚才|推荐的|这|那)?(?:几|[两三])道(?:菜)?|(?:刚才)?推荐的|剩下的|其他的)?(?:我)?(?:都|全都|全部)(?:要|点|来|加上)$/.test(request)
    const reference = '(?:它|这(?:道(?:菜)?|个|款)|刚(?:(?:才)?那道(?:菜)?|(?:才)?(?:加|新增|保存|录入)的(?:那(?:道(?:菜)?|个|款))?))'
    const orderPattern = new RegExp('^(?:(?:刚)?(?:加|添|保存|新增)(?:好了?|完(?:了)?))?' +
      '(?:(?:现在|马上|直接|那就|那|就|先|请|你|可不可以|能不能|可以|能|帮我|替我|给我|我想|我要|我))*' +
      '(?:(?:点(?:一下)?|加上?|来(?:一份|一杯|一道)?|要)' + reference + '|(?:点|下)个?单)(?:吗|吧|呀|嘛|啦)?$')
    const order = orderPattern.test(request) || /^(?:那)?就(?:点|要)?(?:它|这个|这道菜?)(?:吧|呀|啦)?$/.test(request)
    if (!excluded && !all && !order) return null
    if (!context || (order && context.kind !== 'addedDish') || (!order && context.kind !== 'recommendations')) {
      return { reply: '好呀，想点哪几道？告诉布布菜名，我给你准备待确认单。' }
    }
    if (context.dishes.some(dish => !dish)) return { reply: '刚才那份菜单里有菜现在点不到了。告诉布布你想点的菜名，我再帮你准备。' }
    let dishes = context.dishes
    if (excluded) {
      const names = excluded[1].split(/[、,，]|和|以及/).map(name => normalizeName(name.replace(/^[「『“"]|[」』”"]$/g, '')))
      if (names.some(name => dishes.filter(dish => normalizeName(dish.name) === name).length !== 1)) {
        return { reply: '布布在刚才那几道里没对上「' + excluded[1] + '」。你想留下哪几道呀？' }
      }
      dishes = dishes.filter(dish => !names.includes(normalizeName(dish.name)))
      if (!dishes.length) return { reply: '刚才推荐的菜都划掉啦。想吃别的可以告诉我～' }
    }
    const day = identifyDay(mealRequest, today)
    if (day.error) return { reply: day.error }
    const date = day.explicit ? day.date : context.date || today
    if (date < today || date > dateOffset(today, MAX_FUTURE)) return { reply: '告诉布布你想点哪天吧，可以准备今天起 30 天内的点单。' }
    const mealType = identifyMeal(mealRequest, context.mealType || selectedMeal)
    if (!mealType) return { reply: '这几道想安排在午餐还是晚餐呀？' }
    return prepareAdd(member, openId, today, date, mealType, dishes)
  }

  function requestedMealFocus(text) {
    const pending = /待确认|未确认|没确认|没有确认|草稿/.test(text)
    const confirmed = /已确认|已经确认/.test(text) || (!pending && /确认过的/.test(text))
    if (pending && confirmed) return 'both'
    return pending ? 'pending' : confirmed ? 'confirmed' : null
  }

  function validMealContext(raw, today) {
    if (!raw || typeof raw.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.date) ||
        !mealCode(raw.mealType)) return null
    const day = identifyDay(raw.date, today)
    return day.date && day.date >= dateOffset(today, -MAX_FUTURE) && day.date <= dateOffset(today, MAX_FUTURE)
      ? { date: day.date, mealType: mealCode(raw.mealType),
        ...(['confirmed', 'pending'].includes(raw.focus) ? { focus: raw.focus } : {}) } : null
  }

  async function smartChat(event, text, openId, today, selectedMeal) {
    const member = await memberOf(db, openId)
    if (!modelAvailable) return { reply: '聪明模式现在用不了。可以切到厨房规则继续查菜单和点单。' }
    const context = await recentKitchenContext(event.kitchenContext, member, today)
    const menuContext = context && context.dishes.every(Boolean) ? {
      kind: context.kind, dishNames: context.dishes.map(dish => dish.name),
      ...(context.date ? { date: context.date } : {}),
      ...(MEAL_LABEL[context.mealType] ? { meal: MEAL_LABEL[context.mealType] } : {})
    } : undefined
    const priorMeal = validMealContext(event.mealContext, today)
    const cancellationRequest = CANCEL_NEGATED.test(text) || isCancel(text) || cancelFollowUp(text) ||
      (event.cancelContext && CANCEL_SLOT.test(text.replace(/[\s,，。!?！？]+/g, '')))
    let mealContext
    let mealFacts
    const readMeal = async (scope) => {
      if (mealContext && mealContext.date === scope.date && mealContext.mealType === scope.mealType &&
          mealContext.focus === scope.focus) return mealFacts
      const { confirmedDishes, pendingDishes } = await mealOrderNames(member, scope.date, scope.mealType)
      const safeNames = names => names.map(safeText).filter(name => name && name.length <= 50)
      mealContext = scope
      mealFacts = {
        date: scope.date, meal: MEAL_LABEL[scope.mealType], ...(scope.focus ? { focus: scope.focus } : {}),
        ...(scope.focus === 'pending' ? {} : { confirmedDishes: safeNames(confirmedDishes) }),
        ...(scope.focus === 'confirmed' ? {} : { pendingDishes: safeNames(pendingDishes) })
      }
      return mealFacts
    }
    const mentionDay = identifyDay(text, today)
    const mentionMeal = identifyMeal(text, null)
    const focus = requestedMealFocus(text) || priorMeal?.focus
    const dependsOnPreviousMeal = priorMeal && !cancellationRequest && !mentionDay.explicit && !mentionMeal &&
      /这顿|这一餐|刚才那顿|这[几些]道|健康|均衡|营养|搭配|清淡|油腻|建议|怎么样|待确认|草稿|已确认/.test(text) && text.length <= 40
    const previousMeal = dependsOnPreviousMeal ? await readMeal(validMealContext({ ...priorMeal, focus }, today)) : undefined
    const resolveReadTool = async (rawCall) => {
      const choice = validatedTool(rawCall)
      if (cancellationRequest || !choice || choice.name !== 'ask_kitchen_records' || choice.args.topic !== 'orders') return null
      const request = choice.args.request || text
      const toolDay = identifyDay(request, today)
      if (toolDay.error || mentionDay.error) return null
      const date = mentionDay.explicit ? mentionDay.date : toolDay.explicit ? toolDay.date : priorMeal?.date || today
      const mealType = mentionMeal || identifyMeal(request, priorMeal?.mealType || selectedMeal)
      const scope = validMealContext({ date, mealType, focus }, today)
      return scope ? readMeal(scope) : null
    }
    let output
    try {
      output = await model(text, openId, {
        tools: SMART_TOOLS, turns: Array.isArray(event.turns) ? event.turns.slice(-2) : [],
        menuContext, previousMeal, resolveReadTool
      })
    } catch (_) {
      // 已有保存回执的明确请求仍可准备待确认单。
    }
    if (output && output.error === 'private') return { reply: '请去掉联系方式等敏感内容，再发一次。' }
    const call = validatedTool(output && output.toolCall)
    const answered = !!(call || (typeof output === 'string' && output.trim()))
    if (CANCEL_NEGATED.test(text)) return { reply: '好呀，这单先保留着。', usedModel: answered }
    const recentCancellation = await cancelRecent(event, text, member, openId, today)
    if (recentCancellation) return { ...recentCancellation, usedModel: answered }
    const accepted = safeText(text) && await acceptedMealOffer(event, text, member, openId, today, selectedMeal)
    if (accepted) return { ...accepted, usedModel: answered }
    const query = safeText(text) && menuSearchQuery(text)
    if (query) {
      const search = await searchMenu(query, member)
      if (search) return { ...search, usedModel: answered }
    }
    if ((answered || context?.kind === 'addedDish') && safeText(text)) {
      const followUp = await prepareFollowUp(text, context, member, openId, today, selectedMeal)
      if (followUp) return { ...followUp, usedModel: answered }
    }
    if (output && output.limited === 'interval') return { reply: '两条消息发得有点近，等几秒再试。', ...(mealContext ? { mealContext } : {}) }
    if (typeof output === 'string' && output.trim()) {
      return { reply: output.trim().slice(0, 1600), usedModel: true, modelTurn: true, ...(mealContext ? { mealContext } : {}) }
    }
    if (!call) return { reply: '这次聪明模式没接住，稍后再试一次吧。' }
    const { args } = call
    switch (call.name) {
      case 'plan_table': {
        const fields = {}
        for (const key of ['a','b','have','avoid']) {
          if (args[key]) fields[key] = args[key].slice(0,100)
        }
        if (/^[1-9][0-9]{0,2}$/.test(args.minutes)) fields.time = Number(args.minutes)
        if (args.count) fields.count = Number(args.count)
        if (args.only === 'yes') fields.only = true
        if (args.fresh === 'yes') fields.fresh = true
        return {reply:'我把条件填进配餐卡了，先核对一下。', panel:{name:'planner',fields}, usedModel:true}
      }
      case 'open_kitchen_panel': {
        const swap = args.panel === 'swap' && /换|替换/.test(text) && !/不换|别换|不要换|如果换/.test(text)
        const name = args.panel === 'swap' && !swap ? 'shared_menu' : args.panel
        return { reply: '好呀，「' + PANEL_LABEL[name] + '」的入口就在这儿～', panel: { name, ...(swap ? { request: args.request || text } : {}) }, usedModel: true }
      }
      case 'ask_kitchen_records': {
        if (args.topic === 'orders') {
          const facts = await resolveReadTool(call)
          if (facts) {
            const groups = [
              facts.confirmedDishes?.length ? '已确认：' + facts.confirmedDishes.join('、') : '',
              facts.pendingDishes?.length ? '待确认：' + facts.pendingDishes.join('、') : ''
            ].filter(Boolean)
            const status = facts.focus === 'pending' ? '待确认的菜' : facts.focus === 'confirmed' ? '已确认的菜' : '已保存的点单'
            const mealLabel = facts.date + '的' + facts.meal
            const reply = groups.length
              ? mealLabel + '。' + groups.join('。') + '。这次布布还没整理完，可以接着问我。'
              : '布布还没查到' + mealLabel + '的' + status + '。'
            return { reply, mealContext, usedModel: true }
          }
        }
        return { reply: await kitchenRecordReply(args, text, openId, member, today, selectedMeal), usedModel: true }
      }
      case 'prepare_kitchen_order':
        return { ...await smartOrder(args, openId, member, today, selectedMeal), usedModel: true }
      case 'look_up_menu': {
        const lookup = lookupIntent(args, text)
        return lookup ? { lookup } : { reply: '要新增哪道菜？把菜名发给我，我来整理食材。', usedModel: true }
      }
    }
  }

  async function smartLookup(event, openId) {
    const member = await memberOf(db, openId)
    check(event.smartTools === true && event.modelConsent === true && event.kitchenConsent === true &&
      event.modelProvider === MODEL_PROVIDER, 'MODEL_DISABLED', '请先开启聪明模式。')
    const text = chatText(event.text)
    const { task, name, orderTogether } = event.lookup || {}
    if (task === 'recommend' && orderTogether && acceptsOffer(text)) {
      const today = chinaDate(now())
      const context = await recentKitchenContext({ ...orderTogether, kind: 'addedDish' }, member, today)
      const main = context?.dishes[0]
      if (!main || !context.mealType || !context.date || context.date < today ||
          context.date > dateOffset(today, MAX_FUTURE)) {
        return { reply: '刚才那道菜现在没法加进点单了，告诉布布你想换哪道吧。' }
      }
      const mainId = dishView(main).id
      const suggestions = await assistantMenu(event, '给「' + main.name + '」搭配一两道不同的家常菜', openId, { task: 'recommend', excludeId: mainId })
      const menu = await menuFor(member)
      const available = new Map(menu.map(row => [dishView(row).id, row]))
      if (!available.has(mainId)) return { reply: '刚才那道菜现在没法加进点单了，告诉布布你想换哪道吧。' }
      const sides = (suggestions.menuRecommendations || []).map(dish => dish.id)
        .filter(id => id !== mainId && available.has(id)).slice(0, 2)
      const dishIds = [mainId, ...sides]
      const prepared = await prepareAdd(member, openId, today, context.date, context.mealType, dishIds.map(id => available.get(id)))
      if (!prepared.proposal) return prepared
      return {
        ...prepared,
        reply: prepared.reply + (sides.length ? '' : '布布先把这道菜留好，其他搭配还可以再选。'),
        kitchenContext: { kind: 'recommendations', dishIds, date: context.date, mealType: context.mealType }
      }
    }
    const intent = ['recommend', 'dish'].includes(task) && lookupIntent({ task, dishName: typeof name === 'string' ? name : '' }, text)
    invalid(intent)
    const result = await assistantMenu(event, text, openId, intent)
    if (!result.menuRecommendations || !result.menuRecommendations.length) return result
    const day = identifyDay(text, chinaDate(now()))
    return {
      ...result,
      kitchenContext: { kind: 'recommendations', dishIds: result.menuRecommendations.map(dish => dish.id),
        ...(day.explicit && day.date ? { date: day.date } : {}),
        mealType: identifyMeal(text, null) }
    }
  }

  function chatText(input) {
    invalid(typeof input === 'string' && input.length > 0 && input.length <= 600)
    const text = input.normalize('NFKC').trim()
    invalid(text.length && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(text))
    return text
  }
  async function chat(event, openId) {
    const text = chatText(event.text)
    const today = chinaDate(now())
    const selectedMeal = mealCode(event.mealType)
    if (event.smartTools === true && event.modelConsent === true && event.modelProvider === MODEL_PROVIDER) {
      return smartChat(event, text, openId, today, selectedMeal)
    }
    const preference=await preferenceReply(text,openId)
    if(preference)return {reply:preference}
    const household=await householdReply(text,openId,today,selectedMeal)
    if(household) return {reply:household}
    if(/(?:这周|本周|本星期|这星期).*(?:喜欢|最爱|不喜欢|低评|偏好|收藏|评价|受欢迎|好评)|(?:喜欢|不喜欢|偏好|受欢迎|好评).*(?:这周|本周)/.test(text)) {
      return {reply:await weekSummary(await memberOf(db,openId),today,/受欢迎|最多好评/.test(text))}
    }
    if (CANCEL_NEGATED.test(text)) return {reply:'好，暂不取消任何订单。'}
    if (cancelFollowUp(text) || explicitCancelSlot(text) || event.cancelContext || event.recentOrder || event.pendingOrderPreview === true) {
      const recentCancellation = await cancelRecent(event, text, await memberOf(db, openId), openId, today)
      if (recentCancellation) return recentCancellation
    }
    if(isCancel(text)) return cancellation(text,await memberOf(db,openId),openId,today)
    const saved = savedMealRequest(text)
    if (saved && typeof getSavedMeal === 'function') {
      return reuseSavedMeal(saved.name, saved.meal, saved.tomorrow ? dateOffset(today, 1) : today, openId, today)
    }
    const cookingAdvice = /(?:怎么|如何)(?:制作|做|炒|炖|烧|腌|煎|蒸|煮|调味|调酱|替换|代替|替代)|(?:什么|多大|多小)火候|用(?:大|中|小)火|(?:煮|蒸|炒|炖|煎|腌|烧|焖|烤)(?:多久|几分钟)|(?:用什么|什么食材|拿什么).{0,6}(?:替代|代替|替换)|(?:做法|烹饪步骤|烹饪技巧)(?:是|有|是什么|有哪些|[。！!?？]|$)/u.test(text)
    const query = menuSearchQuery(text)
    if (query && (query.explicit || !isAdd(text))) {
      const search = await searchMenu(query, await memberOf(db, openId))
      if (search) return search
    }
    const menuReply = await assistantMenu(event, text, openId)
    if (menuReply) return menuReply
    if (!cookingAdvice && isAdd(text)) return adding(text,await memberOf(db,openId),openId,today,selectedMeal)
    if (!cookingAdvice && /什么菜|介绍|什么食材|什么做的|用什么|有什么|含什么|里面有|食材|新菜|上新|配料|新加/.test(text)) {
      const explicit = /菜单里|共享菜单|新菜|上新|新加|这道菜|那道菜|配料|什么食材/.test(text)
      const reply = await describe(text, await memberOf(db, openId), explicit)
      if (reply) return { reply }
    }
    if(modelAvailable && event.modelConsent===true && event.modelProvider===MODEL_PROVIDER) {
      await memberOf(db,openId)
      try {
        const output=await model(text,openId)
        if(output && output.limited==='interval') return {reply:'连着问得太快啦，稍等几秒再发。厨房记录照样能查。'}
        if(typeof output==='string'&&output.trim()) return {reply:output.trim().slice(0,1600),usedModel:true}
      } catch (_) { /* A model failure can't make a database change. */ }
      return {reply:'这次没能连接到可选问答服务。'+HELP}
    }
    if (cookingAdvice) {
      return {reply: modelAvailable
        ? '想听做法、火候或食材替换？打开「厨房工具」，开启聪明模式，再发一次这条问题。'
        : '聪明模式暂不可用。你可以问我菜名和配料，我会按共享菜单查询。'}
    }
    return {reply:HELP}
  }
  async function apply(event, openId) {
    const member=await memberOf(db,openId)
    const payload=verifyToken(event.token,openId,member)
    const shared={openId,pairId:member.pairId,date:payload.date,mealType:payload.mealType,
      proposalId:payload.nonce,proposalExpiresAt:payload.expiresAt}
    if(payload.kind==='cancel') {
      const result=await cancelAssistantOrder({...shared,orderId:payload.orderId,expectedFingerprint:payload.fingerprint})
      return {reply:'好啦，布布已经取消了你 '+payload.date+' 的'+MEAL_LABEL[payload.mealType]+'订单。',removedOrderId:result.removedOrderId}
    }
    const result=await appendAssistantDishes({...shared,dishIds:payload.dishIds,weekGuard:payload.weekGuard})
    return {reply:result.changed?'好啦，布布帮你存进点单草稿了。到点单页看一眼，就能确认这顿啦～':'这些菜已经在你的点单草稿里啦，可以到点单页看看。',order:result.order}
  }
  return async function assistant(event,openId) {
    switch(event.op){
      case 'info': return {
        modelAvailable, actionsAvailable,
        kitchenAvailable: typeof assistantOptions.kitchen === 'function',
        modelProvider: modelAvailable || typeof assistantOptions.kitchen === 'function' ? MODEL_PROVIDER : ''
      }
      case 'chat': return chat(event,openId)
      case 'smartLookup': return smartLookup(event, openId)
      case 'prepareWeek':
      case 'prepareTable': return prepareTable(event, openId)
      case 'prepareMenuPick': return prepareMenuPick(event, openId)
      case 'apply': return apply(event,openId)
      default: return invalid(false)
    }
  }
}
module.exports={createAssistant,ASSISTANT_PREFS,chinaDate,weekWindow}
