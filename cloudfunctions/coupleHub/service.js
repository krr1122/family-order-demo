'use strict'
const food = require('./food')
const crypto = require('crypto')
const { createMoments } = require('./moments')
const { createPhoneBindings, PHONE_BINDINGS } = require('./phone')
const { createAssistant } = require('./assistant')
const { safeText } = require('./deepseek')
const { createSharedMenu } = require('./shared-menu')
const { createKitchenOverview } = require('./kitchen-overview')
const { createWeek,verifyWeekSlot,recipeKey } = require('./week')
const {createWeekBuy}=require('./week-buy')
const { createFridge } = require('./fridge')
const { createMenuShopping } = require('./menu-shopping')
const { createCookNotes } = require('./cook-notes')

const COLLECTIONS = Object.freeze({
  accounts: 'bubu_accounts',
  invites: 'bubu_invites',
  pairs: 'bubu_pairs',
  dishes: 'bubu_dishes',
  orders: 'bubu_orders',
  notifications: 'bubu_notifications',
  shopping: 'bubu_shopping',
  dailyCooks: 'bubu_daily_cooks',
  phones: PHONE_BINDINGS,
  assistantActions: 'bubu_assistant_actions',
  sharedMenus: 'bubu_shared_menus',
  cookNotes: 'bubu_cook_notes',
  activity: 'bubu_activity'
})
const ROLES = ['cook', 'order']
// Legacy database slots identify members only. They do not define who cooks.
const MEMBER_NAMES = { cook: '成员一', order: '成员二' }
const memberName = (member, slot) => (member && member.displayName) || MEMBER_NAMES[slot] || '厨房成员'
const MEAL_NAMES = { breakfast: '午餐', lunch: '午餐', dinner: '晚餐', snack: '加餐', supper: '宵夜' }
const MANAGED = ['dishes', 'orders', 'notifications']
const OPERATIONS = ['get', 'set', 'update']
const FORM = {
  dishes: {
    name: ['text', 80], cuisine: ['text', 24], price: ['number'],
    description: ['text', 2000], minutes: ['minutes'], ingredients: ['ingredients'],
    imageFileId: ['text', 1000],
    isActive: ['boolean'], createTime: ['text', 48], updateTime: ['text', 48]
  },
  orders: {
    date: ['date'], mealType: ['meal'], dishes: ['orderedDishes'],
    totalPrice: ['number'], confirmed: ['boolean'],
    confirmedTime: ['text', 48], createTime: ['text', 48]
  },
  notifications: {
    type: ['text', 32], dishNames: ['text', 2500], totalPrice: ['number'],
    confirmedTime: ['text', 48], date: ['date'], mealType: ['meal'],
    read: ['boolean']
  }
}
const QUERIES = {
  dishes: { isActive: ['boolean'] },
  orders: { date: ['date'], mealType: ['meal'], confirmed: ['boolean'], creatorOpenId: ['text', 128] },
  notifications: { read: ['boolean'] }
}
const SORTS = { dishes: ['createTime', 'updateTime'], orders: ['date', 'createTime'], notifications: ['createTime'] }
const DEFAULT_SORT = { dishes: 'createTime', orders: 'date', notifications: 'createTime' }
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)
const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const codeHash = (...args) => crypto.createHash('sha256').update(JSON.stringify(args)).digest('hex').slice(0, 32)
const opposite = (role) => role === 'cook' ? 'order' : 'cook'

class RequestError extends Error {
  constructor(code, message) {
    super(message); this.code = code
  }
}
function check(value, code, message) {
  if (!value) throw new RequestError(code, message)
}
function invalid(value) { check(value, 'BAD_INPUT', '参数格式不正确') }
function validate(value, rule) {
  switch (rule[0]) {
    case 'text':
      invalid(typeof value === 'string' && value.length <= rule[1]); return value
    case 'minutes':
      invalid(Number.isInteger(value) && value >= 0 && value <= 1440); return value
    case 'number':
      invalid(typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1000000); return value
    case 'boolean':
      invalid(typeof value === 'boolean'); return value
    case 'date': {
      invalid(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value))
      const d = new Date(value + 'T00:00:00Z')
      invalid(!Number.isNaN(d.valueOf()) && d.toISOString().slice(0, 10) === value); return value
    }
    case 'meal':
      invalid(typeof value === 'string' && /^[a-z]{3,16}$/.test(value)); return value
    case 'ingredients':
      invalid(Array.isArray(value) && value.length <= 100)
      return value.map((item) => {
        if (typeof item === 'string') return validate(item, ['text', 100])
        invalid(plain(item))
        return pick(item, { name: ['text', 100], quantity: ['text', 100], amount: ['text', 100], unit: ['text', 25] })
      })
    case 'orderedDishes':
      invalid(Array.isArray(value) && value.length <= 100)
      return value.map((item) => {
        invalid(plain(item))
        const dish = pick(item, { dishId: ['text', 160], name: ['text', 80], price: ['number'], ingredients: ['ingredients'], imageFileId: ['text', 1000], addedTime: ['text', 48], createTime: ['text', 48] })
        invalid(typeof dish.dishId === 'string' && dish.dishId.length && typeof dish.name === 'string' && dish.name.length)
        return dish
      })
    default:
      throw new Error('Unexpected schema')
  }
}
function pick(data, form) {
  invalid(plain(data))
  const accepted = {}
  Object.keys(form).forEach((key) => {
    if (own(data, key) && data[key] !== undefined && data[key] !== null) {
      accepted[key] = validate(data[key], form[key])
    }
  })
  return accepted
}

function codeForInvite() {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
  return Array.from(crypto.randomBytes(12), (v) => alphabet[v & 31]).join('')
}
function normalizeCode(code) {
  invalid(typeof code === 'string' && code.length <= 32)
  const normalized = code.toUpperCase().replace(/[\s-]/g, '')
  invalid(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{12}$/.test(normalized))
  return normalized
}
function recordKey(pairId, collection, logicalId) {
  return codeHash(pairId, collection, logicalId)
}
function publicRecord(doc) {
  if (!doc) return null
  const { pairId, logicalId, _id, _openid, recipientRole, revision, noticeLogicalId, ...data } = doc
  return { ...data, _id: logicalId || _id }
}
const avatarChoices = ['bubu', 'yier']
function takeAvatar(member, fallback) {
  return member && avatarChoices.includes(member.avatarChoice) ? member.avatarChoice : fallback
}
function accountView(openId, member, partner) {
  const paired = Boolean(member && member.pairId)
  return {
    openId,
    paired,
    role: paired ? member.role : null,
    pairId: paired ? member.pairId : null,
    partnerRole: paired ? opposite(member.role) : null,
    memberId: paired ? member.role : null,
    displayName: (member && member.displayName) || (paired ? memberName(null, member.role) : ''),
    partnerMemberId: paired ? opposite(member.role) : null,
    partnerDisplayName: paired ? memberName(partner, opposite(member.role)) : null,
    ...(takeAvatar(member, null) || paired ? {
      avatarChoice: takeAvatar(member, member.role === 'order' ? 'yier' : 'bubu')
    } : {}),
    ...(paired && partner ? {
      partnerAvatarChoice: takeAvatar(partner, member.role === 'order' ? 'bubu' : 'yier')
    } : {})
  }
}
function priceTotal(dishes) {
  return Math.round(dishes.reduce((sum, d) => sum + (d.price || 0), 0) * 10) / 10
}
function notFound(error) {
  const code = error && (error.errCode || error.code)
  const msg = String(error && (error.errMsg || error.message || error) || '')
  return code === 'DATABASE_DOCUMENT_NOT_EXIST' || code === 'DATABASE_DOCUMENT_NOT_FOUND' ||
    /document (?:with _id [0-9a-f]+ )?(?:does not exist|not exist|not found)(?:\s|$|[.:])/i.test(msg)
}
async function fetchDoc(handle, collection, id) {
  try {
    const { data } = await handle.collection(collection).doc(id).get()
    return (Array.isArray(data) ? data[0] : data) || null
  } catch (e) {
    if (notFound(e)) return null
    throw e
  }
}
function createService(db, {
  now = Date.now, log = console, getTempFileURL, storageEnv, phoneEnv, requestPhone, assistantEnv, assistantModel, assistantKitchen, recognizer
} = {}) {
  const withTransaction = async (operation) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const answer = await db.runTransaction(operation)
        return answer && own(answer, 'result') ? answer.result : answer
      } catch (err) {
        // WX wraps document-level transaction conflicts as SDK errors and can
        // lose the code which CloudBase uses to trigger its own retry.
        const conflict = err && (err.code === 'DATABASE_TRANSACTION_CONFLICT' ||
          /database transaction conflict/i.test(err.errMsg || err.message || ''))
        if (!conflict || attempt >= 2) throw err
        await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1) + crypto.randomInt(25)))
      }
    }
  }
  const time = () => new Date(now()).toISOString()
  function validDishImage(fileId, pairId) {
    const m = /^cloud:\/\/([a-zA-Z0-9_.-]+)\/bubu-dishes\/([a-f0-9]{32})\/([a-zA-Z0-9_-]+\.(?:jpg|jpeg|png|webp))$/i.exec(fileId)
    return Boolean(m && m[2] === pairId && (!storageEnv || m[1] === storageEnv || m[1].startsWith(storageEnv + '.')))
  }
  async function dishImageUrls(event, openId) {
    invalid(Array.isArray(event.fileIds) && event.fileIds.length > 0 && event.fileIds.length <= 50)
    const member = await memberOf(db, openId)
    const fileIds = [...new Set(event.fileIds)]
    invalid(fileIds.every((id) => typeof id === 'string' && id.length <= 1000 && validDishImage(id, member.pairId)))
    check(getTempFileURL, 'CLOUD_ERROR', '未能读取图片，请稍后重试')
    const result = await getTempFileURL(fileIds.map((fileID) => ({ fileID, maxAge: 900 })))
    return { fileList: result.fileList || [] }
  }
  const accountId = (openId) => codeHash('account', openId)
  const getAccount = (handle, openId) => fetchDoc(handle, COLLECTIONS.accounts, accountId(openId))
  const putAccount = (handle, openId, data) => handle.collection(COLLECTIONS.accounts).doc(accountId(openId)).set({ data })
  async function memberOf(handle, openId) {
    const member = await getAccount(handle, openId)
    check(member && member.pairId && ROLES.includes(member.role), 'NOT_PAIRED', '请先完成情侣绑定')
    const pair = await fetchDoc(handle, COLLECTIONS.pairs, member.pairId)
    check(pair && pair[member.role] === accountId(openId), 'NOT_PAIRED', '请先完成情侣绑定')
    return { ...member, peerId: pair[opposite(member.role)], pairedAt: pair.createdAt || null }
  }
  async function getPartner(handle, member) {
    if (!member.peerId) return null
    const partner = await fetchDoc(handle, COLLECTIONS.accounts, member.peerId)
    return partner && partner.pairId === member.pairId && partner.role === opposite(member.role) ? partner : null
  }
  async function status(openId) {
    const member = await getAccount(db, openId)
    if (!member || !member.pairId) return { account: accountView(openId, member) }
    const activeMember = await memberOf(db, openId)
    const account = accountView(openId, activeMember, await getPartner(db, activeMember))
    if (typeof activeMember.pairedAt === 'string' && Number.isFinite(Date.parse(activeMember.pairedAt))) {
      account.pairedAt = activeMember.pairedAt
    }
    return { account }
  }
  async function profile(event, openId) {
    const trimmed = validate(event.displayName, ['text', 80]).trim()
    check(trimmed.length && [...trimmed].length <= 20 &&
      !/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/u.test(trimmed),
      'BAD_NAME', '请输入 1 到 20 个字的称呼，不要包含换行或控制字符')
    await withTransaction(async (tx) => {
      const prior = await getAccount(tx, openId)
      if (prior) {
        await tx.collection(COLLECTIONS.accounts).doc(accountId(openId)).update({ data: { displayName: trimmed } })
      } else {
        await putAccount(tx, openId, { displayName: trimmed, createdAt: time() })
      }
    })
    return status(openId)
  }
  async function updateAvatar(event, openId) {
    const choice = event.avatarChoice
    check(avatarChoices.includes(choice), 'BAD_AVATAR', '请选择布布或一二头像')
    await withTransaction(async (tx) => {
      const prior = await getAccount(tx, openId)
      if (prior) {
        await tx.collection(COLLECTIONS.accounts).doc(accountId(openId)).update({ data: { avatarChoice: choice } })
      } else {
        await putAccount(tx, openId, { avatarChoice: choice, createdAt: time() })
      }
    })
    return status(openId)
  }
  async function addActivity(transaction, member, entity, operation, summary) {
    const id = crypto.randomBytes(16).toString('hex')
    await transaction.collection(COLLECTIONS.activity).doc(id).set({
      data: { pairId: member.pairId, actorRole: member.role, actorName: memberName(member, member.role), entity, operation, summary, createdAt: time() }
    })
  }
  async function invite(event, openId) {
    const code = codeForInvite()
    const inviteId = codeHash('invite', code)
    const expiresAt = new Date(now() + 24 * 60 * 60 * 1000).toISOString()
    return withTransaction(async (tx) => {
      const member = await getAccount(tx, openId)
      check(!member || !member.pairId, 'ALREADY_PAIRED', '你已绑定，无需再生成邀请码')
      // Only the newest invite held by this account can be used.
      const pending = { inviteId, displayName: (member && member.displayName) || '', createdAt: (member && member.createdAt) || time() }
      if (takeAvatar(member, null)) pending.avatarChoice = member.avatarChoice
      await putAccount(tx, openId, pending)
      await tx.collection(COLLECTIONS.invites).doc(inviteId).set({
        data: { inviterOpenId: openId, expiresAt }
      })
      if (member && member.inviteId) await tx.collection(COLLECTIONS.invites).doc(member.inviteId).remove()
      return { code, expiresAt, account: accountView(openId, pending) }
    })
  }
  async function join(event, openId) {
    const invitationId = codeHash('invite', normalizeCode(event.code))
    return withTransaction(async (tx) => {
      const joining = await getAccount(tx, openId)
      check(!joining || !joining.pairId, 'ALREADY_PAIRED', '你已绑定，不能再加入另一组')
      const invitation = await fetchDoc(tx, COLLECTIONS.invites, invitationId)
      check(invitation && invitation.expiresAt > time(), 'INVALID_INVITE', '邀请码无效、已过期或已使用')
      check(invitation.inviterOpenId !== openId, 'OWN_INVITE', '不能使用自己的邀请码')
      const inviter = await getAccount(tx, invitation.inviterOpenId)
      check(inviter && inviter.inviteId === invitationId && !inviter.pairId, 'INVALID_INVITE', '邀请码无效、已过期或已使用')
      const issuerSlot = 'cook'
      const role = opposite(issuerSlot)
      const pairId = crypto.randomBytes(16).toString('hex')
      const pair = {
        [issuerSlot]: accountId(invitation.inviterOpenId),
        [role]: accountId(openId),
        createdAt: time()
      }
      const inviterAccount = { pairId, role: issuerSlot, displayName: inviter.displayName || '', createdAt: inviter.createdAt || time() }
      const member = { pairId, role, displayName: (joining && joining.displayName) || '', createdAt: (joining && joining.createdAt) || time() }
      if (takeAvatar(inviter, null)) inviterAccount.avatarChoice = inviter.avatarChoice
      if (takeAvatar(joining, null)) member.avatarChoice = joining.avatarChoice
      await tx.collection(COLLECTIONS.pairs).doc(pairId).set({ data: pair })
      await putAccount(tx, invitation.inviterOpenId, inviterAccount)
      await putAccount(tx, openId, member)
      await tx.collection(COLLECTIONS.invites).doc(invitationId).remove()
      if (joining && joining.inviteId) await tx.collection(COLLECTIONS.invites).doc(joining.inviteId).remove()
      await addActivity(tx, member, 'pair', 'join', '完成情侣绑定')
      return { account: accountView(openId, member, inviterAccount) }
    })
  }
  function queryWhere(collection, source, member) {
    invalid(source === undefined || plain(source))
    const result = { pairId: member.pairId }
    if (collection === 'notifications') result.recipientRole = member.role
    for (const k of Object.keys(source || {})) {
      invalid(own(QUERIES[collection], k))
      const value = source[k]
      if (k === 'date' && plain(value)) {
        invalid(Object.keys(value).length === 2 && own(value, 'gte') && own(value, 'lte'))
        const start = validate(value.gte, ['date'])
        const end = validate(value.lte, ['date'])
        invalid(start <= end)
        result.date = db.command.gte(start).and(db.command.lte(end))
      } else {
        result[k] = validate(value, QUERIES[collection][k])
      }
    }
    return result
  }
  async function read(event, openId) {
    const member = await memberOf(db, openId)
    const name = event.collection
    const collection = db.collection(COLLECTIONS[name])
    const partner = name === 'orders' || name === 'notifications' ? await getPartner(db, member) : null
    const view = (doc) => {
      const record = publicRecord(doc)
      if (record && name === 'orders') {
        record.creatorName = record.creatorOpenId === openId ? memberName(member, member.role) :
          memberName(partner, opposite(member.role))
      }
      if (record && name === 'notifications') record.creatorName = memberName(partner, opposite(member.role))
      return record
    }
    if (event.id !== undefined) {
      invalid(typeof event.id === 'string' && event.id.length > 0 && event.id.length <= 160)
      const doc = await fetchDoc(db, COLLECTIONS[name], recordKey(member.pairId, name, event.id))
      const accessible = doc && doc.pairId === member.pairId && (name !== 'notifications' || doc.recipientRole === member.role)
      return { data: accessible ? view(doc) : null }
    }
    const filter = queryWhere(name, event.where, member)
    const sort = event.sort === undefined ? { field: DEFAULT_SORT[name], direction: 'asc' } : event.sort
    invalid(plain(sort) && SORTS[name].includes(sort.field) && ['asc', 'desc'].includes(sort.direction))
    const skip = event.skip === undefined ? 0 : event.skip
    const limit = event.limit === undefined ? 20 : event.limit
    invalid(Number.isInteger(skip) && skip >= 0 && skip <= 10000 && Number.isInteger(limit) && limit >= 1 && limit <= 100)
    const result = await collection.where(filter).orderBy(sort.field, sort.direction).orderBy('_id', 'asc').skip(skip).limit(limit).get()
    return { data: (result.data || []).map(view) }
  }
  async function write(event, openId) {
    const name = event.collection
    const op = event.op
    invalid(name === 'dishes' ? ['set', 'update'].includes(op) : name === 'notifications' && op === 'update')
    const incoming = pick(event.data, FORM[name])
    return withTransaction(async (tx) => {
      const member = await memberOf(tx, openId)
      const logicalId = event.id
      invalid(typeof logicalId === 'string' && logicalId.length > 0 && logicalId.length <= 160)
      const id = recordKey(member.pairId, name, logicalId)
      const collectionName = COLLECTIONS[name]
      const ref = tx.collection(collectionName).doc(id)
      const existing = await fetchDoc(tx, collectionName, id)
      check(!existing || existing.pairId === member.pairId, 'NOT_FOUND', '记录不存在')
      check(op !== 'update' || existing, 'NOT_FOUND', '记录不存在')
      let payload = { ...incoming }
      let operation = existing ? 'update' : 'add'
      if (name === 'dishes' && op !== 'remove') {
        if (payload.imageFileId) invalid(validDishImage(payload.imageFileId, member.pairId))
        if (!existing || op === 'set') invalid(typeof payload.name === 'string' && payload.name.trim().length > 0)
        payload.updateTime = time()
        if (payload.isActive === false && existing && existing.isActive !== false) operation = 'remove'
        if (payload.isActive === true && existing && existing.isActive === false) operation = 'restore'
      }
      if (name === 'notifications') {
        check(existing.recipientRole === member.role, 'NOT_FOUND', '记录不存在')
        invalid(payload.read === true)
        payload = { read: true }
      }
      if (op === 'update') {
        if (Object.keys(payload).length) await ref.update({ data: payload })
      } else {
        check(!existing, 'ALREADY_EXISTS', '菜品已存在，请刷新后重试')
        payload.createTime = time()
        await ref.set({ data: { ...payload, pairId: member.pairId, logicalId } })
      }
      if (name === 'dishes') {
        const dishName = payload.name || (existing && existing.name) || ''
        await addActivity(tx, member, name, operation, dishName)
      }
      return { _id: logicalId, stats: { updated: op === 'update' || (op === 'set' && !!existing) ? 1 : 0, removed: op === 'remove' ? 1 : 0 } }
    })
  }
  // Deterministic IDs and transaction reads prevent a concurrent seed from overwriting edits.
  // Commit each bounded chunk, then mark seed complete only after every chunk succeeded.
  async function defaultDishes(event, openId, restore) {
    invalid(Array.isArray(event.dishes) && event.dishes.length > 0 && event.dishes.length <= 50)
    const defaults = new Map()
    for (const item of event.dishes) {
      invalid(plain(item) && typeof item._id === 'string' && item._id.length > 0 && item._id.length <= 160)
      const data = pick(item, FORM.dishes)
      invalid(typeof data.name === 'string' && data.name.trim().length > 0)
      defaults.set(item._id, data)
    }
    const rows = [...defaults]
    const total = { created: 0, restored: 0, skipped: 0 }
    const member = await memberOf(db, openId)
    const pairRef = db.collection(COLLECTIONS.pairs).doc(member.pairId)
    invalid(rows.every(([, data]) => !data.imageFileId || validDishImage(data.imageFileId, member.pairId)))
    if (!restore) {
      const pair = await fetchDoc(db, COLLECTIONS.pairs, member.pairId)
      if (pair.seededAt) return { ...total, skipped: rows.length }
    }
    for (let i = 0; i < rows.length; i += 8) {
      const batch = rows.slice(i, i + 8)
      const counts = await withTransaction(async (tx) => {
        const part = { created: 0, restored: 0, skipped: 0 }
        const activeMember = await memberOf(tx, openId)
        check(activeMember.pairId === member.pairId, 'NOT_PAIRED', '绑定状态已经改变，请重试')
        const existing = await Promise.all(batch.map(([key]) =>
          fetchDoc(tx, COLLECTIONS.dishes, recordKey(member.pairId, 'dishes', key))))
        for (let j = 0; j < batch.length; j++) {
          const [logicalId, data] = batch[j]
          const ref = tx.collection(COLLECTIONS.dishes).doc(recordKey(member.pairId, 'dishes', logicalId))
          if (!existing[j]) {
            await ref.set({ data: {
              ...data, pairId: member.pairId, logicalId, isActive: true,
              createTime: time(), updateTime: time()
            } })
            part.created++
          } else if (restore && existing[j].isActive === false) {
            await ref.update({ data: { isActive: true, updateTime: time() } })
            part.restored++
          } else part.skipped++
        }
        if (restore && (part.created || part.restored)) {
          await addActivity(tx, member, 'dishes', 'restore', `恢复 ${part.created + part.restored} 道默认菜品`)
        }
        return part
      })
      for (const label of Object.keys(total)) total[label] += counts[label]
    }
    if (!restore) await pairRef.update({ data: { seededAt: time() } })
    return total
  }
  async function appendOrderDish(event, openId) {
    const date = validate(event.date, ['date'])
    const mealType = validate(event.mealType, ['meal'])
    const dishId = validate(event.dishId, ['text', 160])
    invalid(dishId.length > 0)
    return withTransaction(async (tx) => {
      const member = await memberOf(tx, openId)
      const dish = await fetchDoc(tx, COLLECTIONS.dishes, recordKey(member.pairId, 'dishes', dishId))
      check(dish && dish.isActive !== false, 'NOT_FOUND', '这道菜已下架，请刷新菜单')
      const logicalId = codeHash('order', date, mealType, openId)
      const id = recordKey(member.pairId, 'orders', logicalId)
      const existing = await fetchDoc(tx, COLLECTIONS.orders, id)
      const dishes = [...(existing && existing.dishes || [])]
      if (dishes.some((d) => d.dishId === dishId)) {
        return { data: publicRecord({ ...existing, creatorName: memberName(member, member.role), _id: id }), reopened: false, changed: false }
      }
      check(dishes.length < 100, 'ORDER_FULL', '每餐最多可添加 100 道菜')
      dishes.push({ dishId, name: dish.name, price: dish.price || 0 })
      const order = {
        date, mealType, dishes, totalPrice: priceTotal(dishes), confirmed: false, confirmedTime: '',
        creatorOpenId: openId, creatorName: memberName(member, member.role),
        createTime: (existing && existing.createTime) || time(),
        pairId: member.pairId, logicalId, revision: crypto.randomBytes(16).toString('hex'),
        noticeLogicalId: (existing && existing.noticeLogicalId) || ''
      }
      await tx.collection(COLLECTIONS.orders).doc(id).set({ data: order })
      await addActivity(tx, member, 'orders', 'add', `${date} ${MEAL_NAMES[mealType] || mealType} · ${dish.name}`)
      return { data: publicRecord(order), reopened: !!(existing && existing.confirmed), changed: true }
    })
  }
  function assistantSlot(dateInput, mealInput) {
    const date = validate(dateInput, ['date'])
    const mealType = mealInput === 'lunch' ? 'breakfast' : mealInput
    invalid(mealType === 'breakfast' || mealType === 'dinner')
    const today = new Date(now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
    check(date >= today, 'ASSISTANT_PAST_DATE', '只能操作今天及以后的订单')
    return { date, mealType }
  }
  function orderFingerprint(order) {
    if (!order) return null
    return crypto.createHash('sha256').update(JSON.stringify([
      order.logicalId || order._id, order.creatorOpenId,
      order.date, order.mealType, order.createTime, order.confirmed || false,
      order.confirmedTime || '', order.revision || '',
      (order.dishes || []).map((dish) => [dish.dishId, dish.name, dish.price])
    ])).digest('hex')
  }
  function scopedOrderKey(pairId, date, mealType, openId) {
    const logicalId = codeHash('order', date, mealType, openId)
    return { logicalId, id: recordKey(pairId, 'orders', logicalId) }
  }
  async function getAssistantOrder({ openId, pairId, date: rawDate, mealType: rawMeal }) {
    const { date, mealType } = assistantSlot(rawDate, rawMeal)
    const member = await memberOf(db, openId)
    check(member.pairId === pairId, 'NOT_PAIRED', '绑定状态已经改变，请重新获取建议')
    const { id } = scopedOrderKey(pairId, date, mealType, openId)
    const order = await fetchDoc(db, COLLECTIONS.orders, id)
    check(!order || (order.creatorOpenId === openId && order.pairId === pairId), 'NOT_OWN_ORDER', '只能操作自己的订单')
    return { order: publicRecord(order), fingerprint: orderFingerprint(order) }
  }
  async function reserveAssistantAction(tx, openId, pairId, proposalId, proposalExpiresAt) {
    invalid(typeof proposalId === 'string' && /^[a-f0-9]{32}$/.test(proposalId) && Number.isSafeInteger(proposalExpiresAt))
    check(proposalExpiresAt > now(), 'ASSISTANT_PLAN_EXPIRED', '这份建议已过期，请重新询问小助手')
    invalid(proposalExpiresAt <= now() + 5 * 60 * 1000)
    const id = recordKey(pairId, 'assistantActions', codeHash('assistantAction', openId, proposalId))
    const used = await fetchDoc(tx, COLLECTIONS.assistantActions, id)
    check(!used, 'ASSISTANT_PLAN_USED', '这份建议已处理，请不要重复确认')
    return () => tx.collection(COLLECTIONS.assistantActions).doc(id).set({
      data: { pairId, consumedAt: time(), expiresAt: new Date(proposalExpiresAt) }
    })
  }
  async function appendAssistantDishes({ openId, pairId, date: rawDate, mealType: rawMeal, dishIds, proposalId, proposalExpiresAt, weekGuard }) {
    const { date, mealType } = assistantSlot(rawDate, rawMeal)
    invalid(Array.isArray(dishIds) && dishIds.length > 0 && dishIds.length <= 8)
    invalid(dishIds.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 160))
    return withTransaction(async (tx) => {
      const member = await memberOf(tx, openId)
      check(member.pairId === pairId, 'NOT_PAIRED', '绑定状态已经改变，请重新获取建议')
      const commitAction = await reserveAssistantAction(tx, openId, pairId, proposalId, proposalExpiresAt)
      const { id, logicalId } = scopedOrderKey(pairId, date, mealType, openId)
      const existing = await fetchDoc(tx, COLLECTIONS.orders, id)
      check(!existing || (existing.creatorOpenId === openId && existing.pairId === pairId), 'NOT_OWN_ORDER', '只能操作自己的订单')
      check(!existing || !existing.confirmed, 'ALREADY_CONFIRMED', '这餐订单已经确认，小助手不会改动它，请到点单页查看')
      const uniqueIds = [...new Set(dishIds)]
      const current = await Promise.all(uniqueIds.map((dishId) =>
        fetchDoc(tx, COLLECTIONS.dishes, recordKey(pairId, 'dishes', dishId))))
      check(current.every((dish) => dish && dish.pairId === pairId && dish.isActive !== false &&
        typeof dish.name === 'string' && dish.name.length > 0), 'NOT_FOUND', '建议里有菜品已下架或不存在，请刷新菜单后重试')
      if(weekGuard){
        await verifyWeekSlot(tx,kitchenDeps,pairId,weekGuard.revision,date,mealType,dishIds)
        check(current.every((dish,i)=>recipeKey(dish)===weekGuard.keys[i]),'WEEK_CHANGED','菜谱有变化，请重新核对这餐。')
      }
      const dishes = [...(existing && existing.dishes || [])]
      const additions = []
      uniqueIds.forEach((dishId, i) => {
        if (!dishes.some((entry) => entry.dishId === dishId)) {
          const dish = current[i]
          const entry = { dishId, name: dish.name, price: dish.price || 0 }
          dishes.push(entry)
          additions.push(entry.name)
        }
      })
      if (!additions.length) {
        await commitAction()
        return { order: publicRecord(existing), changed: false }
      }
      check(dishes.length <= 100, 'ORDER_FULL', '每餐最多可添加 100 道菜')
      const order = {
        date, mealType, dishes, totalPrice: priceTotal(dishes), confirmed: false, confirmedTime: '',
        creatorOpenId: openId, creatorName: memberName(member, member.role),
        createTime: (existing && existing.createTime) || time(),
        pairId, logicalId, revision: crypto.randomBytes(16).toString('hex'),
        noticeLogicalId: (existing && existing.noticeLogicalId) || ''
      }
      await tx.collection(COLLECTIONS.orders).doc(id).set({ data: order })
      await addActivity(tx, member, 'orders', 'add', `${date} ${MEAL_NAMES[mealType]} · ${additions.join('、')}`)
      await commitAction()
      return { order: publicRecord(order), changed: true }
    })
  }
  async function cancelAssistantOrder({
    openId, pairId, date: rawDate, mealType: rawMeal, orderId, expectedFingerprint, proposalId, proposalExpiresAt
  }) {
    const { date, mealType } = assistantSlot(rawDate, rawMeal)
    invalid(typeof orderId === 'string' && orderId.length > 0 && orderId.length <= 160)
    invalid(typeof expectedFingerprint === 'string' && /^[a-f0-9]{64}$/.test(expectedFingerprint))
    return withTransaction(async (tx) => {
      const member = await memberOf(tx, openId)
      check(member.pairId === pairId, 'NOT_PAIRED', '绑定状态已经改变，请重新获取建议')
      const commitAction = await reserveAssistantAction(tx, openId, pairId, proposalId, proposalExpiresAt)
      const logicalId = orderId
      const id = recordKey(pairId, 'orders', logicalId)
      const order = await fetchDoc(tx, COLLECTIONS.orders, id)
      check(order && order.pairId === pairId, 'NOT_FOUND', '这份订单已不存在，请重新查看')
      check(order.creatorOpenId === openId, 'NOT_OWN_ORDER', '只能取消自己的订单')
      const currentSlot = assistantSlot(order.date, order.mealType)
      check(currentSlot.date === date && currentSlot.mealType === mealType &&
        orderFingerprint(order) === expectedFingerprint, 'ASSISTANT_ORDER_CHANGED', '这份订单已发生变化，请查看后重新确认取消')
      let notice = null
      if (order.noticeLogicalId) {
        const noticeId = recordKey(pairId, 'notifications', order.noticeLogicalId)
        const receipt = await fetchDoc(tx, COLLECTIONS.notifications, noticeId)
        if (receipt && receipt.pairId === pairId && receipt.orderId === logicalId && receipt.recipientRole === opposite(member.role)) {
          notice = tx.collection(COLLECTIONS.notifications).doc(noticeId)
        }
      }
      await tx.collection(COLLECTIONS.orders).doc(id).remove()
      if (notice) await notice.remove()
      await addActivity(tx, member, 'orders', 'cancel', `取消${order.confirmed ? '已确认' : '待确认'}订单：${date} ${MEAL_NAMES[mealType]}`)
      await commitAction()
      return { removedOrderId: logicalId, changed: true }
    })
  }
  async function modifyOrder(event, openId) {
    const orderId = validate(event.orderId, ['text', 160])
    invalid(orderId.length > 0)
    const removeItems = event.action === 'removeOrderDishes'
    const cancel = event.action === 'cancelDraft'
    let removeSet
    if (removeItems) {
      invalid(Array.isArray(event.dishIds) && event.dishIds.length > 0 && event.dishIds.length <= 100)
      removeSet = new Set(event.dishIds.map((id) => validate(id, ['text', 160])))
    }
    return withTransaction(async (tx) => {
      const member = await memberOf(tx, openId)
      const id = recordKey(member.pairId, 'orders', orderId)
      const existing = await fetchDoc(tx, COLLECTIONS.orders, id)
      if (!existing) {
        check(removeItems || cancel, 'NOT_FOUND', '这份订单已不存在')
        return { data: null, removed: false, changed: false }
      }
      check(existing.pairId === member.pairId, 'NOT_FOUND', '这份订单已不存在')
      check(existing.creatorOpenId === openId || (removeItems && existing.confirmed), 'NOT_OWN_ORDER', '不能更改搭档的待确认订单')
      const creatorName = existing.creatorOpenId === openId ? memberName(member, member.role) :
        memberName(await getPartner(tx, member), opposite(member.role))
      const view = (data) => publicRecord({ ...data, creatorName })
      const ref = tx.collection(COLLECTIONS.orders).doc(id)
      const summary = `${existing.date} ${MEAL_NAMES[existing.mealType] || existing.mealType}`
      if (cancel) {
        check(!existing.confirmed, 'ALREADY_CONFIRMED', '这份订单已确认，不能取消草稿')
        await ref.remove()
        await addActivity(tx, member, 'orders', 'remove', summary)
        return { data: null, removed: true, changed: true }
      }
      if (removeItems) {
        const original = existing.dishes || []
        const dishes = original.filter((dish) => !removeSet.has(dish.dishId))
        if (dishes.length === original.length) return { data: view(existing), removed: false, changed: false }
        if (dishes.length === 0) {
          await ref.remove()
          await addActivity(tx, member, 'orders', 'remove', summary)
          return { data: null, removed: true, changed: true }
        }
        const patch = { dishes, totalPrice: priceTotal(dishes), revision: crypto.randomBytes(16).toString('hex') }
        await ref.update({ data: patch })
        await addActivity(tx, member, 'orders', 'remove', summary)
        return { data: view({ ...existing, ...patch }), removed: false, changed: true }
      }
      if (existing.confirmed) return { data: view(existing), changed: false }
      check(Array.isArray(existing.dishes) && existing.dishes.length > 0, 'EMPTY_ORDER', '请先添加菜品')
      const patch = { confirmed: true, confirmedTime: time(), totalPrice: priceTotal(existing.dishes) }
      const noticeId = existing.noticeLogicalId || crypto.randomBytes(16).toString('hex')
      await ref.update({ data: { ...patch, noticeLogicalId: noticeId, revision: crypto.randomBytes(16).toString('hex') } })
      await tx.collection(COLLECTIONS.notifications).doc(recordKey(member.pairId, 'notifications', noticeId)).set({
        data: {
          logicalId: noticeId, orderId, pairId: member.pairId, recipientRole: opposite(member.role),
          type: 'order_confirmed', creatorName: memberName(member, member.role), read: false,
          dishNames: existing.dishes.map((dish) => dish.name).join('、').slice(0, 2500),
          date: existing.date, mealType: existing.mealType, ...patch, createTime: time()
        }
      })
      await addActivity(tx, member, 'orders', 'confirm', summary)
      return { data: view({ ...existing, ...patch }), changed: true }
    })
  }
  async function shopping(event, openId) {
    const date = validate(event.date, ['date'])
    invalid(['get', 'set', 'clear'].includes(event.op))
    const name = event.op === 'set' ? food.key(validate(event.name, ['text', 100])) : ''
    if (event.op === 'set') invalid(name.length > 0 && typeof event.picked === 'boolean')
    const view = (items) => Object.fromEntries(items.map((name) => [food.key(name), true]))
    if (event.op === 'get') {
      const member = await memberOf(db, openId)
      const id = recordKey(member.pairId, 'shopping', date)
      const record = await fetchDoc(db, COLLECTIONS.shopping, id)
      return { picked: view(record && record.items || []) }
    }
    return withTransaction(async (tx) => {
      const member = await memberOf(tx, openId)
      const id = recordKey(member.pairId, 'shopping', date)
      const record = await fetchDoc(tx, COLLECTIONS.shopping, id)
      const prior = [...new Set((record && record.items || []).map(food.key))]
      const items = new Set(prior)
      if (event.op === 'clear') items.clear()
      else if (event.picked) items.add(name)
      else items.delete(name)
      if (items.size === prior.length) return { picked: view(prior) }
      check(items.size <= 300, 'SHOPPING_FULL', '采购清单项目数已达上限')
      const list = [...items]
      const ref=tx.collection(COLLECTIONS.shopping).doc(id)
      if(record) await ref.update({data:{items:list}})
      else await ref.set({data:{pairId:member.pairId,date,items:list,extras:[],atHome:[]}})
      await addActivity(tx, member, 'shopping', event.op === 'clear' ? 'clear' : event.picked ? 'pick' : 'unpick', name || date)
      return { picked: view(list) }
    })
  }
  async function dailyCook(event, openId) {
    const date = validate(event.date, ['date'])
    invalid(event.op === 'get' || event.op === 'set')
    async function assignmentView(handle, member, assignment) {
      if (!assignment) return null
      const target = assignment.memberId === member.role ? member : await getPartner(handle, member)
      return { memberId: assignment.memberId, displayName: memberName(target, assignment.memberId), updatedAt: assignment.updatedAt }
    }
    if (event.op === 'get') {
      const member = await memberOf(db, openId)
      const id = recordKey(member.pairId, 'dailyCooks', date)
      const current = await fetchDoc(db, COLLECTIONS.dailyCooks, id)
      return { date, assignment: await assignmentView(db, member, current) }
    }
    invalid(ROLES.includes(event.memberId))
    return withTransaction(async (tx) => {
      const member = await memberOf(tx, openId)
      const id = recordKey(member.pairId, 'dailyCooks', date)
      const current = await fetchDoc(tx, COLLECTIONS.dailyCooks, id)
      if (current && current.memberId === event.memberId) {
        return { date, assignment: await assignmentView(tx, member, current), changed: false }
      }
      const record = { pairId: member.pairId, date, memberId: event.memberId, updatedAt: time() }
      const assignment = await assignmentView(tx, member, record)
      await tx.collection(COLLECTIONS.dailyCooks).doc(id).set({ data: record })
      await addActivity(tx, member, 'dailyCook', current ? 'change' : 'assign', `${date} · ${assignment.displayName}`)
      return { date, assignment, changed: true }
    })
  }
  async function activity(event, openId) {
    const member = await memberOf(db, openId)
    const result = await db.collection(COLLECTIONS.activity)
      .where({ pairId: member.pairId })
      .orderBy('createdAt', 'desc').orderBy('_id', 'asc').limit(30).get()
    const partner = await getPartner(db, member)
    return { items: (result.data || []).map((doc) => {
      const { actorRole, ...record } = publicRecord(doc)
      const actor = actorRole === member.role ? member : partner
      return { ...record, actorMemberId: actorRole, actorName: record.actorName || memberName(actor, actorRole) }
    }) }
  }
  const moments = createMoments({
    db, withTransaction, time, check, invalid, fetchDoc, recordKey,
    memberOf, memberName, addActivity, dishCollection: COLLECTIONS.dishes
  })
  const phones = createPhoneBindings({ db, env: phoneEnv, now, check, withTransaction, fetchDoc, accountId, requestPhone })
  // Only space requests by three seconds across cloud instances. No daily count or chat text is persisted.
  const limitAssistant = (provider, channel = 'chat') => typeof provider === 'function' ? async (input, openId, options) => {
    const text = typeof input === 'string' ? input : input.text
    if (typeof openId !== 'string' || !safeText(text)) return { error: 'private' }
    const clock = now()
    const key = channel === 'chat' ? codeHash('assistant-model-interval', accountId(openId)) : codeHash('assistant-web-interval', accountId(openId))
    const allowed = await withTransaction(async (tx) => {
      const prior = await fetchDoc(tx, COLLECTIONS.assistantActions, key)
      if (prior && clock - prior.lastCall < 3000) return 'interval'
      const expiresAt = new Date(clock + 86400000)
      await tx.collection(COLLECTIONS.assistantActions).doc(key).set({ data: {
        kind: 'model-interval', lastCall: clock, expiresAt
      } })
      return true
    })
    if (allowed !== true) return { limited: allowed }
    return options ? provider(input, options) : provider(input)
  } : null
  const kitchenDeps = { db, withTransaction, time, now, fetchDoc, recordKey, codeHash,
    memberOf, memberName, getPartner, accountId, collections: COLLECTIONS,
    check, invalid, validate, addActivity, appendAssistantDishes, getAssistantOrder, publicRecord }
  const sharedMenu = createSharedMenu(kitchenDeps)
  const kitchenOverview = createKitchenOverview({ ...kitchenDeps, readDailyCook: dailyCook })
  const assistant = createAssistant({
    db, withTransaction, time, now, check, invalid, fetchDoc, recordKey,
    memberOf, memberName, accountId, collections: COLLECTIONS,
    appendAssistantDishes, cancelAssistantOrder, getAssistantOrder, orderFingerprint,
    readDailyCook: (openId, date) => dailyCook({ op: 'get', date }, openId),
    getSavedMeal: (name, openId) => sharedMenu({ op: 'previewSaved', name, allowPrefix: true }, openId),
    assistantOptions: {
      hmacKey: assistantEnv && assistantEnv.BUBU_ASSISTANT_HMAC_KEY,
      model: limitAssistant(assistantModel),
      kitchen: limitAssistant(assistantKitchen, 'web')
    }
  })
  const {fridge,verifyStock} = createFridge(kitchenDeps)
  const recognize=require('./recognition').createRecognition(kitchenDeps,recognizer,assistantEnv)
  const weekBuy=createWeekBuy(kitchenDeps)
  const week=createWeek({...kitchenDeps,verifyStock})
  const together=require('./together').createTogether(kitchenDeps)
  async function kitchenDay(openId){
    const read=fn=>fn({op:'get'},openId)
    const [today,pair,menu,stock,buy]=await Promise.all([
      kitchenOverview({op:'today'},openId),read(together),read(week),read(fridge),read(weekBuy)
    ])
    check([pair.date,menu.today,stock.date,buy.today].every(d=>d===today.date),'DAY_CHANGED','跨日了，请刷新今天的饭桌。')
    const planned=(menu.plan?.slots||[]).filter(s=>s.date===today.date).map(s=>({
      meal:s.meal,names:s.dishes.map(d=>d.name)
    }))
    const active=buy.active&&buy.active.end>=today.date?buy.active:null
    const weekly=active?{total:active.rows.length,done:active.rows.filter(r=>r.picked).length,changed:active.menuChanged}:null
    return {today,pair,planned,weekly,waiting:!!buy.pending,
      reminders:require('./reminders').reminders(today,stock,buy),
      fridgeCount:stock.items.filter(x=>!x.expired).length}
  }
  const menuShopping = createMenuShopping({...kitchenDeps,verifyStock})
  const cookNotes = createCookNotes(kitchenDeps)
  return async function serve(event, openId, context) {
    try {
      check(typeof openId === 'string' && openId.length > 0, 'NOT_LOGGED_IN', '未能获取微信登录身份，请重新进入小程序')
      invalid(plain(event))
      let body
      switch (event.action) {
        case 'status': body = await status(openId); break
        case 'accountInfo': body = { ...await status(openId), phone: await phones.info(openId) }; break
        case 'bindPhone': {
          const phone = await phones.bind(openId, event.code, context)
          body = { ...await status(openId), phone }; break
        }
        case 'unbindPhone': {
          const phone = await phones.unbind(openId)
          body = { ...await status(openId), phone }; break
        }
        case 'profile': body = await profile(event, openId); break
        case 'avatar': body = await updateAvatar(event, openId); break
        case 'invite': body = await invite(event, openId); break
        case 'join': body = await join(event, openId); break
        case 'activity': body = await activity(event, openId); break
        case 'sharedMenu': body = await sharedMenu(event, openId); break
        case 'kitchenOverview': {
          body = await kitchenOverview(event, openId)
          if(event.op==='today'){
            try{
              const [stock,buy]=await Promise.all([fridge({op:'get'},openId),weekBuy({op:'get'},openId)])
              if(stock.date!==body.date||buy.today!==body.date)throw Error('date changed')
              const rows=require('./reminders').reminders(body,stock,buy)
              if(rows.length)body.reminders=rows
            }catch(_){body.remindersUnavailable=true}
          }
          break
        }
        case 'together': body=await together(event,openId); break
        case 'kitchenDay': body=await kitchenDay(openId); break
        case 'weekBuy': body=await weekBuy(event,openId); break
        case 'week': body=await week(event,openId); break
        case 'fridge': body = await fridge(event,openId); break
        case 'menuShopping': body = await menuShopping(event, openId); break
        case 'cookNotes': body = await cookNotes(event, openId); break
        case 'recognize': body=await recognize(event,openId); break
        case 'assistant':
          body = await assistant(event, openId)
          if(event.op==='info'&&recognizer)body.mediaAvailable=true
          break
        case 'seedDishes': body = await defaultDishes(event, openId, false); break
        case 'restoreDishes': body = await defaultDishes(event, openId, true); break
        case 'appendOrderDish': body = await appendOrderDish(event, openId); break
        case 'confirmOrder':
        case 'cancelDraft':
        case 'removeOrderDishes': body = await modifyOrder(event, openId); break
        case 'moments': body = await moments(event, openId); break
        case 'dailyCook': body = await dailyCook(event, openId); break
        case 'shopping': body = await shopping(event, openId); break
        case 'dishImageUrls': body = await dishImageUrls(event, openId); break
        case 'data':
          invalid(MANAGED.includes(event.collection) && OPERATIONS.includes(event.op))
          body = event.op === 'get' ? await read(event, openId) : await write(event, openId)
          break
        default: throw new RequestError('BAD_INPUT', '不支持的操作')
      }
      return { ok: true, ...body }
    } catch (err) {
      if (err instanceof RequestError) return { ok: false, code: err.code, message: err.message }
      log.error('[coupleHub]', err && (err.errCode || err.code || err.name) || 'internal_error')
      return { ok: false, code: 'CLOUD_ERROR', message: '云端操作失败，请稍后重试' }
    }
  }
}

module.exports = { createService, COLLECTIONS }
