'use strict'
const { MODEL: MODEL_PROVIDER } = require('./deepseek')
const crypto = require('crypto')
const ASSISTANT_PREFS = 'bubu_assistant_prefs'
const ACTION_TTL = 5 * 60 * 1000
const MAX_PREFS = 40
const MAX_FUTURE = 30
const DAY = 86400000
const MEAL_LABEL = { breakfast: '午餐', dinner: '晚餐' }
const CUISINE_LABEL = { home: '家常菜', staple: '主食', drink: '饮品', dessert: '甜点', snack: '小吃', fruit: '水果' }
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
  orderFingerprint, getAssistantOrder, readDailyCook, assistantOptions = {}
}) {
  const hmacKey = typeof assistantOptions.hmacKey === 'string' && Buffer.byteLength(assistantOptions.hmacKey) >= 32 ? assistantOptions.hmacKey : null
  const model = assistantOptions.model
  const actionsAvailable = !!hmacKey && typeof appendAssistantDishes === 'function' && typeof cancelAssistantOrder === 'function'
  const modelAvailable = typeof model === 'function'
  const scope = (openId, member) => recordKey(member.pairId, 'assistantSubject', accountId(openId))
  const hmac = (encoded) => crypto.createHmac('sha256', hmacKey).update(encoded).digest('base64url')
  function proposal(kind, user, member, {date, mealType, dishes, orderId, fingerprint, confirmed}) {
    const current = now()
    const expiresAt = current + ACTION_TTL
    const nonce = crypto.randomBytes(16).toString('hex')
    const payload = { version:1, kind, scope:scope(user, member), day:chinaDate(current), date, mealType,
      expiresAt, nonce, ...(kind === 'add' ? { dishIds: dishes.map(d=>d.id) } : { orderId, fingerprint }) }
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
  async function cancellation(text, member, openId, today, selectedMeal) {
    if (!actionsAvailable) return {reply:'布布的点单操作还没配置。可以到点单页手动操作。'}
    const where = identifyDay(text,today)
    if (where.error) return {reply:where.error}
    const lastDay = dateOffset(today,MAX_FUTURE)
    if (where.explicit && (where.date<today || where.date>lastDay)) return {reply:'我只能帮你取消今天起 30 天内、由你发起的订单。'}
    if (/(?:搭档|对方|另一半|对象)的(?:点单|订单|午餐|晚餐)/.test(text)) return {reply:'我只能帮你取消你自己发起的订单。'}
    const mealWords = /午餐|午饭|中午|中饭|晚餐|晚饭|今晚|晚上|明晚|明午|今午/.test(text)
    const explicitMeal = mealWords ? identifyMeal(text,null) : null
    const direct = mealWords && explicitMeal
    let ownOrders
    if (direct) {
      ownOrders=await getDayOrders(member, where.date, explicitMeal||selectedMeal)
    } else {
      const date = where.explicit ? where.date : db.command.gte(today).and(db.command.lte(lastDay))
      ownOrders=await rows(collections.orders,{pairId:member.pairId,date},'date','asc',200)
    }
    const candidates = ownOrders.filter(o=>o.creatorOpenId===openId && mealCode(o.mealType) &&
      o.date>=today && o.date<=lastDay && (!where.explicit || o.date===where.date) &&
      (!explicitMeal || mealCode(o.mealType)===explicitMeal) && Array.isArray(o.dishes) && o.dishes.length)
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
    if (!picks.length) return {reply:'没找到这段日期内由你发起的可取消订单。搭档的订单不会列出来。'}
    if (picks.length===1 && direct) return {reply:'找到了你发起的订单。请检查并确认后再取消。',proposal:picks[0]}
    return {reply:'选一笔你要取消的订单，再确认。现在还没有取消任何订单。',cancelChoices:picks}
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
    if(targets.length>8)return {reply:'一次请点不超过 8 道菜，我不会自动删减你的清单。'}
    const dishes=targets.map(dishView)
    const existing=getAssistantOrder ? await getAssistantOrder({openId,pairId:member.pairId,date:day.date,mealType}) : null
    if(existing && existing.order && existing.order.confirmed) return {reply:'你在这顿已经有已确认的订单。我不会替你改已确认的订单，请在点单页处理。'}
    const names = dishes.map(d=>d.name).join('、')
    const label = day.date === today ? '今天' : day.date === dateOffset(today,1) ? '明天' : day.date
    const meal = MEAL_LABEL[mealType]
    const pattern = await familiarDish(member,today,dishes)
    const social = pattern
      ? '「' + pattern.name + '」近四周点过 ' + pattern.count + ' 回，是厨房里的老熟人啦！'
      : '还想加点别的？把这顿想吃的菜名一起告诉我就好。'
    const intro = sameAsYesterday(text)
      ? '好呀，' + label + meal + '照着昨天来：' + names + '。'
      : '好呀，' + label + meal + '想吃' + names + '，我先把名单摆这儿。'
    const omitted = skipped.length ? '「' + skipped.join('、') + '」现在不在菜单里，我先没算进去。' : ''
    return { reply: intro + omitted + social,
      proposal:proposal('add',openId,member,{date:day.date,mealType,dishes})}
  }
  async function describe(text, member) {
    const menu=await menuFor(member)
    const mentioned=findMentions(menu,text)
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
    return '共享菜单没有找到这个菜名。可以发完整菜名，或问我「最近录入了哪些新菜」。'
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
      const orders = await getDayOrders(member,date,meal)
      const confirmed = orders.filter(order=>order.confirmed === true)
      const names = [...new Set(confirmed.flatMap(order=>(order.dishes||[]).map(d=>d.name)).filter(x=>typeof x==='string'&&x))].slice(0,10)
      if (!names.length) return mealName + '还没有已确认的菜。' + (tease ? '锅比菜单先准备好了。' : '草稿不算已下单。')
      let text = mealName + '已确认：' + names.join('、') + '。'
      if (tease) text += names.length >= 4 ? '这阵容一排开，灶台得开个协调会。'
        : names.length === 1 ? '今天一菜独挑大梁，碗也少洗一个。' : '这家厨房人不多，菜倒排上了班。'
      return text
    }
    if (/^(?:你是谁|你会什么|你能做什么|管家(?:在吗|能做什么))[呀啊呢。？！?!\s]*$/.test(clean)) return HELP
    return null
  }
  async function chat(event, openId) {
    invalid(typeof event.text==='string'&&event.text.length>0&&event.text.length<=600)
    const text=event.text.normalize('NFKC').trim()
    invalid(text.length && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(text))
    const preference=await preferenceReply(text,openId)
    if(preference)return {reply:preference}
    const today=chinaDate(now())
    const selectedMeal=mealCode(event.mealType)
    const household=await householdReply(text,openId,today,selectedMeal)
    if(household) return {reply:household}
    if(/(?:这周|本周|本星期|这星期).*(?:喜欢|最爱|不喜欢|低评|偏好|收藏|评价|受欢迎|好评)|(?:喜欢|不喜欢|偏好|受欢迎|好评).*(?:这周|本周)/.test(text)) {
      return {reply:await weekSummary(await memberOf(db,openId),today,/受欢迎|最多好评/.test(text))}
    }
    if (/(?:不要|不想|不必|不用|别)(?:帮我)?(?:取消|撤销|删掉|删除|退掉)/.test(text)) return {reply:'好，暂不取消任何订单。'}
    if(isCancel(text)) return cancellation(text,await memberOf(db,openId),openId,today,selectedMeal)
    if(isAdd(text)) return adding(text,await memberOf(db,openId),openId,today,selectedMeal)
    if(/什么菜|介绍|什么食材|什么做的|用什么|有什么|含什么|里面有|食材|新菜|上新|配料|新加|怎么做/.test(text)) {
      return {reply:await describe(text,await memberOf(db,openId))}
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
    return {reply:HELP}
  }
  async function apply(event, openId) {
    const member=await memberOf(db,openId)
    const payload=verifyToken(event.token,openId,member)
    const shared={openId,pairId:member.pairId,date:payload.date,mealType:payload.mealType,
      proposalId:payload.nonce,proposalExpiresAt:payload.expiresAt}
    if(payload.kind==='cancel') {
      const result=await cancelAssistantOrder({...shared,orderId:payload.orderId,expectedFingerprint:payload.fingerprint})
      return {reply:'已取消你在 '+payload.date+' 的'+MEAL_LABEL[payload.mealType]+'订单。',removedOrderId:result.removedOrderId}
    }
    const result=await appendAssistantDishes({...shared,dishIds:payload.dishIds})
    return {reply:result.changed?'已加入你的待确认点单，可以去点单页查看。':'这些菜已在你的待确认点单里。',order:result.order}
  }
  return async function assistant(event,openId) {
    switch(event.op){
      case 'info': return {modelAvailable,actionsAvailable,modelProvider: modelAvailable ? MODEL_PROVIDER : ''}
      case 'chat': return chat(event,openId)
      case 'apply': return apply(event,openId)
      default: return invalid(false)
    }
  }
}
module.exports={createAssistant,ASSISTANT_PREFS,chinaDate,weekWindow}
