'use strict'

const MAX_NAME = 20
const MAX_SAVED = 30
const MAX_DISHES = 8
const MEALS = ['breakfast', 'dinner']
const hashId = (id) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)
const validDishId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 160
const cleanText = (value, max) => {
  if (typeof value !== 'string' || value.length > max * 2 || /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/u.test(value)) return ''
  const trimmed = value.trim()
  return [...trimmed].length <= max ? trimmed : ''
}
const normalized = (text) => text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()

function createSavedMenus({ db, time, check, invalid, fetchDoc, recordKey, codeHash, accountId,
  withTransaction, collections, addActivity, appendAssistantDishes, memberOf, store, readToday, now,
  activeDish, readCurrentOption }) {
  const key = (member) => recordKey(member.pairId, 'savedSharedMenus', 'mealBook')
  function nameOf(value) {
    const name = cleanText(value, MAX_NAME)
    check(name, 'BAD_NAME', '请输入 1 到 20 个字的搭配名称。')
    return name
  }
  async function book(handle, member) {
    const record = await fetchDoc(handle, store, key(member))
    check(!record || (record.pairId === member.pairId && Array.isArray(record.saved)),
      'NOT_FOUND', '未找到你们的常吃搭配。')
    return record
  }
  async function currentDishes(handle, member, ids) {
    const menu = await Promise.all(ids.map(id => activeDish(handle, member, id)))
    check(menu.every(Boolean), 'NOT_FOUND', '搭配里有菜品已下架或不可用，请重新选择。')
    return ids.map((id, i) => ({ id, name: menu[i].name }))
  }
  function belongs(order, member, date, mealType) {
    if (!order || order.pairId !== member.pairId || typeof order.creatorOpenId !== 'string' ||
        order.date !== date || order.mealType !== mealType) return false
    const creator = accountId(order.creatorOpenId)
    return creator === member._id || creator === member.peerId
  }
  const orderId = (member, date, mealType, openId) =>
    recordKey(member.pairId, 'orders', codeHash('order', date, mealType, openId))

  async function confirmedDishIds(tx, member, date, mealType, openId, discovered) {
    const ids = new Set([orderId(member, date, mealType, openId)])
    for (const order of discovered) {
      if (belongs(order, member, date, mealType)) ids.add(orderId(member, date, mealType, order.creatorOpenId))
    }
    const rows = await Promise.all([...ids].sort().map(id => fetchDoc(tx, collections.orders, id)))
    return rows.filter(order => belongs(order, member, date, mealType) && order.confirmed === true)
      .flatMap(order => (order.dishes || []).map(dish => dish.dishId))
  }
  async function save(event, openId, member, date) {
    const name = nameOf(event.name)
    const hasOption = event.optionId !== undefined
    if (hasOption) invalid(hashId(event.optionId))
    else invalid(MEALS.includes(event.mealType))
    const mealType = hasOption ? 'dinner' : event.mealType
    return withTransaction(async tx => {
      // 云开发事务只能按文档 ID 读取，先找到已确认订单的 ID，再在事务中复查订单内容。
      const found = hasOption ? null : await db.collection(collections.orders)
        .where({ pairId: member.pairId, confirmed: true, date })
        .orderBy('date', 'desc').orderBy('_id', 'asc').limit(100).get()
      const current = await memberOf(tx, openId)
      check(current.pairId === member.pairId, 'NOT_PAIRED', '绑定状态已变化，请重新打开常吃搭配。')
      check(readToday() === date, 'BAD_DATE', '日期已变化，请重新打开常吃搭配。')
      let ids
      if (hasOption) {
        const { option } = await readCurrentOption(tx, current, date, event.optionId)
        ids = option.dishes.map(dish => dish.id)
      } else {
        ids = await confirmedDishIds(tx, current, date, mealType, openId, found.data || [])
      }
      const dishIds = [...new Set(ids)]
      check(dishIds.length, 'SAVED_MENU_EMPTY', '今天这餐还没有已确认的菜可以保存。')
      check(dishIds.every(validDishId), 'NOT_FOUND', '这餐有无法识别的菜品，请重新选择。')
      check(dishIds.length <= MAX_DISHES, 'SAVED_MENU_TOO_MANY_DISHES', '一份常吃搭配最多保存 8 道不同的菜。')
      const record = await book(tx, current)
      const prior = record ? record.saved : []
      const matching = prior.find(item => normalized(item.name) === normalized(name))
      if (matching) {
        const sameDishes = matching.dishes.length === dishIds.length &&
          matching.dishes.every(dish => dishIds.includes(dish.id))
        check(matching.mealType === mealType && sameDishes, 'SAVED_MENU_NAME_TAKEN',
          '已有同名搭配，请换一个名字。')
      } else {
        check(prior.length < MAX_SAVED, 'SAVED_MENU_FULL', '你们已保存 30 份常吃搭配。')
      }
      const dishes = await currentDishes(tx, current, dishIds)
      if (matching) return { date, saved: prior }
      const saved = [{ id: codeHash('savedMenu', current.pairId, normalized(name)), name, mealType, dishes }, ...prior]
      check(readToday() === date, 'BAD_DATE', '日期已变化，请重新打开常吃搭配。')
      const ref = tx.collection(store).doc(key(current))
      if (record) await ref.update({ data: { saved } })
      else await ref.set({ data: { pairId: current.pairId, saved, createdAt: time() } })
      await addActivity(tx, current, 'sharedMenu', 'save', name)
      return { date, saved }
    })
  }

  return async function savedMenus(event, openId, member, date) {
    if (event.op === 'save') return save(event, openId, member, date)
    const record = await book(db, member)
    const saved = record ? record.saved : []
    if (event.op === 'listSaved') return { date, saved }
    if (event.op === 'previewSaved') {
      const name = normalized(nameOf(event.name))
      const exact = saved.find(item => normalized(item.name) === name)
      const matches = exact ? [exact] : event.allowPrefix === true
        ? saved.filter(item => normalized(item.name).startsWith(name)) : []
      check(matches.length <= 1, 'SAVED_MENU_AMBIGUOUS', '有几份搭配用这个名字开头，请告诉我完整名称。')
      const item = matches[0]
      check(item, 'SAVED_MENU_NOT_FOUND', '没有找到这份常吃搭配，请确认搭配名称。')
      const dishes = await currentDishes(db, member, item.dishes.map(dish => dish.id))
      return { date, item: { ...item, dishes } }
    }
    invalid(hashId(event.savedId) && typeof event.requestId === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(event.requestId))
    invalid(event.mealType === undefined || MEALS.includes(event.mealType))
    const item = saved.find(entry => entry.id === event.savedId)
    check(item, 'SAVED_MENU_NOT_FOUND', '没有找到这份常吃搭配，请重新打开。')
    const mealType = event.mealType === undefined ? item.mealType : event.mealType
    const result = await appendAssistantDishes({
      openId, pairId: member.pairId, date: event.date, mealType,
      dishIds: item.dishes.map(dish => dish.id),
      proposalId: codeHash('savedMenuAdd', event.requestId, openId, member.pairId, item.id, event.date, mealType),
      proposalExpiresAt: now() + 5 * 60 * 1000
    })
    const { creatorOpenId, ...order } = result.order
    return { order, changed: result.changed }
  }
}

module.exports = { createSavedMenus, cleanText, validDishId, hashId, normalized }
