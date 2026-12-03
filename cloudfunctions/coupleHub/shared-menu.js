'use strict'
const { createHash } = require('crypto')
const MOMENTS = 'bubu_moments'
const FAVORITES = 'bubu_favorites'
const CHINA = 8 * 3600_000
const DAY = 86_400_000
const SLOT = ['cook', 'order']
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
const dayAt = (ms) => new Date(ms + CHINA).toISOString().slice(0, 10)

function createSharedMenu({ db, now = Date.now, time, check, invalid, fetchDoc, recordKey,
  memberOf, withTransaction, collections, addActivity, appendAssistantDishes }) {
  const store = collections.sharedMenus || 'bubu_shared_menus'
  const docId = (member, date) => recordKey(member.pairId, 'sharedMenus', date)
  async function scan(collection, filter, field = '_id', direction = 'asc') {
    const rows = []
    for (let skip = 0; skip < 500; skip += 100) {
      let query = db.collection(collection).where(filter).orderBy(field, direction)
      if (field !== '_id') query = query.orderBy('_id', 'asc')
      const r = await query.skip(skip).limit(100).get()
      rows.push(...(r.data || []))
      if (!r.data || r.data.length < 100) break
    }
    return rows
  }
  const selected = (record, id) => record && record.options.find((option) => option.id === id)
  const expose = (record, member) => ({
    date: record.date,
    mealType: 'dinner',
    options: record.options.map(({ hearts, ...option }) => ({
      ...option, heartCount: SLOT.filter((role) => hearts.includes(role)).length,
      hearted: hearts.includes(member.role), partnerHearted: hearts.some((role) => role !== member.role && SLOT.includes(role))
    }))
  })
  async function build(member, date) {
    const recentDate = dayAt(now() - 6 * DAY)
    const dateWindow = db.command.gte(recentDate).and(db.command.lte(date))
    const base = { pairId: member.pairId }
    const [menu, moments, favorites, orders] = await Promise.all([
      scan(collections.dishes, base),
      scan(MOMENTS, { ...base, type: 'review' }, 'createdAt', 'desc'),
      scan(FAVORITES, base),
      scan(collections.orders, { ...base, date: dateWindow, confirmed: true }, 'date', 'desc')
    ])
    const ratings = new Map()
    const starred = new Set()
    const eaten = new Set()
    const key = (dish, member) => JSON.stringify([dish, member])
    for (const row of moments) {
      if (SLOT.includes(row.actorMemberId) && row.dishId && Number.isInteger(row.rating)) {
        const id = key(row.dishId, row.actorMemberId)
        if (!ratings.has(id)) ratings.set(id, row.rating)
      }
    }
    for (const row of favorites) {
      if (SLOT.includes(row.actorMemberId) && row.dishId) starred.add(key(row.dishId, row.actorMemberId))
    }
    for (const row of orders) {
      for (const dish of row.dishes || []) if (dish && dish.dishId) eaten.add(dish.dishId)
    }
    const rank = []
    for (const dish of menu) {
      const id = dish.logicalId || dish._id
      if (!id || dish.isActive === false || typeof dish.name !== 'string' || !dish.name) continue
      let likes = 0, low = false
      for (const memberId of SLOT) {
        const memberDish = key(id, memberId)
        const rating = ratings.get(memberDish)
        if (rating >= 1 && rating <= 2) low = true
        if (rating >= 4 || starred.has(memberDish)) likes++
      }
      if (low) continue
      const recently = eaten.has(id)
      const extra = ['drink', 'fruit', 'dessert', 'snack'].includes(dish.cuisine)
      rank.push({
        id, name: dish.name, likes, recently, extra,
        score: (likes === 2 ? 20 : likes * 5) + (!recently ? 10 : 0) - (extra ? 5 : 0),
        tie: hash([member.pairId, date, id])
      })
    }
    rank.sort((a, b) => b.score - a.score || a.tie.localeCompare(b.tie))
    const options = []
    const count = Math.min(rank.length, 6)
    const groupSize = count <= 3 ? count : Math.ceil(count / 2)
    for (let start = 0; start < count; start += groupSize) {
      const dishes = rank.slice(start, Math.min(count, start + groupSize))
      const both = dishes.filter((dish) => dish.likes === 2).map((dish) => dish.name)
      const reasons = []
      if (both.length) reasons.push('你们都收藏或给过好评：' + both.join('、'))
      const freshCount = dishes.filter((dish) => !dish.recently).length
      if (orders.length && freshCount) reasons.push(freshCount === dishes.length ? '最近 7 天没有这些菜的已确认点单记录' : '其中 ' + freshCount + ' 道最近 7 天没有已确认点单记录')
      if (!reasons.length) reasons.push(orders.length || ratings.size || starred.size
        ? '按现有菜单和已知偏好搭配，双方共同喜好的记录还不多'
        : '共享收藏、好评和近期点单记录还不足，先按在售菜单搭配')
      options.push({
        id: hash([member.pairId, date, ...dishes.map((dish) => dish.id)]),
        title: options.length ? '换个搭配' : '优先推荐',
        reason: reasons.join('；') + '。',
        dishes: dishes.map(({ id, name }) => ({ id, name })),
        hearts: []
      })
    }
    return { pairId: member.pairId, date, options, createdAt: time() }
  }
  async function eligible(handle, member, option) {
    if (!option) return false
    const rows = await Promise.all(option.dishes.map(({ id }) =>
      fetchDoc(handle, collections.dishes, recordKey(member.pairId, 'dishes', id))))
    return rows.every((dish) => dish && dish.pairId === member.pairId && dish.isActive !== false)
  }
  return async function sharedMenu(event, openId) {
    const date = dayAt(now())
    const member = await memberOf(db, openId)
    const id = docId(member, date)
    if (event.op === 'get') {
      let record = await fetchDoc(db, store, id)
      if (!record) {
        const candidate = await build(member, date)
        record = await withTransaction(async (tx) => {
          const current = await memberOf(tx, openId)
          check(current.pairId === member.pairId, 'NOT_PAIRED', '情侣绑定状态已变化，请重新打开双人菜单')
          const winner = await fetchDoc(tx, store, id)
          if (winner) return winner
          // Don't freeze an empty result if the default menu has not been initialized yet.
          if (candidate.options.length) await tx.collection(store).doc(id).set({ data: candidate })
          return candidate
        })
      }
      check(record.pairId === member.pairId, 'NOT_FOUND', '未找到今天的双人菜单')
      const decisions = await Promise.all(record.options.map((option) => eligible(db, member, option)))
      return expose({ ...record, options: record.options.filter((_, i) => decisions[i]) }, member)
    }
    invalid(['heart', 'add'].includes(event.op) && typeof event.optionId === 'string' && /^[a-f0-9]{32}$/.test(event.optionId))
    if (event.op === 'heart') {
      invalid(typeof event.liked === 'boolean')
      return withTransaction(async (tx) => {
        const current = await memberOf(tx, openId)
        check(current.pairId === member.pairId, 'NOT_PAIRED', '情侣绑定状态已变化，请重新打开双人菜单')
        const record = await fetchDoc(tx, store, id)
        const option = selected(record, event.optionId)
        check(record && record.pairId === member.pairId && await eligible(tx, member, option),
          'NOT_FOUND', '菜单有菜品不可用，请重新打开')
        const hearts = new Set(option.hearts.filter((role) => SLOT.includes(role)))
        const changed = hearts.has(member.role) !== event.liked
        if (changed) {
          if (event.liked) hearts.add(member.role)
          else hearts.delete(member.role)
          const options = record.options.map((other) => other.id === option.id ? { ...other, hearts: [...hearts] } : other)
          await tx.collection(store).doc(id).update({ data: { options } })
          await addActivity(tx, member, 'sharedMenu', event.liked ? 'heart' : 'unheart', option.dishes.map((dish) => dish.name).join('、'))
          return expose({ ...record, options }, member)
        }
        return expose(record, member)
      })
    }
    check(event.date === date, 'BAD_DATE', '这份菜单不是今天的，请重新打开')
    invalid(typeof event.requestId === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(event.requestId))
    const record = await fetchDoc(db, store, id)
    const option = selected(record, event.optionId)
    check(record && record.pairId === member.pairId && option, 'NOT_FOUND', '未找到这份双人菜单，请重新打开')
    const result = await appendAssistantDishes({
      openId, pairId: member.pairId, date, mealType: 'dinner',
      dishIds: option.dishes.map((dish) => dish.id),
      proposalId: hash(['shared-menu-add', event.requestId, openId, member.pairId, option.id, date]),
      proposalExpiresAt: now() + 5 * 60 * 1000
    })
    return { ...result, reply: result.changed ? '已加入你的晚餐待确认点单。' : '这些菜已在你的晚餐待确认点单里。' }
  }
}

module.exports = { createSharedMenu }
