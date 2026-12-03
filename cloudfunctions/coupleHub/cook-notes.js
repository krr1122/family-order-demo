'use strict'

const MAX_DISHES = 20
const SLOTS = ['cook', 'order']

function createCookNotes({ db, withTransaction, memberOf, memberName, getPartner, fetchDoc, recordKey, collections, time, check, invalid, addActivity }) {
  const collection = collections.cookNotes
  const key = (member, dishId, slot) => recordKey(member.pairId, collection, JSON.stringify([dishId, slot]))
  function dishKey(value) {
    invalid(typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 160)
    return value
  }
  async function readDish(handle, member, dishId) {
    const dish = await fetchDoc(handle, collections.dishes, recordKey(member.pairId, 'dishes', dishId))
    return dish && dish.pairId === member.pairId && dish.isActive !== false ? dish : null
  }
  async function list(member, ids) {
    const partner = await getPartner(db, member)
    const group = await Promise.all(ids.map(async dishId => {
      const dish = await readDish(db, member, dishId)
      if (!dish) return []
      const rows = await Promise.all(SLOTS.map(slot => fetchDoc(db, collection, key(member, dishId, slot))))
      return rows.filter(row => row && row.pairId === member.pairId && row.dishId === dishId && SLOTS.includes(row.memberId))
        .map(row => ({
          dishId, dishName: dish.name, memberId: row.memberId, text: row.text, updatedAt: row.updatedAt,
          mine: row.memberId === member.role,
          displayName: memberName(row.memberId === member.role ? member : partner, row.memberId)
        }))
    }))
    const notes = group.flat()
    notes.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.memberId.localeCompare(b.memberId))
    return { notes }
  }

  return async function cookNotes(event, openId) {
    const op = event.op
    if (op === 'list') {
      invalid(Array.isArray(event.dishIds) && event.dishIds.length <= MAX_DISHES)
      const ids = [...new Set(event.dishIds.map(dishKey))]
      return list(await memberOf(db, openId), ids)
    }
    invalid(op === 'save' || op === 'remove')
    const dishId = dishKey(event.dishId)
    let text
    if (op === 'save') {
      invalid(typeof event.text === 'string' && event.text.length <= 800)
      text = event.text.trim()
      invalid(text.length > 0 && [...text].length <= 400 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(text))
    }
    const member = await withTransaction(async tx => {
      const active = await memberOf(tx, openId)
      const dish = await readDish(tx, active, dishId)
      check(dish, 'DISH_NOT_FOUND', '这道菜已下架，请刷新菜单')
      const id = key(active, dishId, active.role)
      const prior = await fetchDoc(tx, collection, id)
      if (prior) check(prior.pairId === active.pairId && prior.memberId === active.role && prior.dishId === dishId,
        'NOT_FOUND', '该备注不存在')
      const ref = tx.collection(collection).doc(id)
      if (op === 'remove' && prior) {
        await ref.remove()
        await addActivity(tx, active, 'cookNotes', 'remove', dish.name)
      } else if (op === 'save' && (!prior || prior.text !== text)) {
        await ref.set({ data: { pairId: active.pairId, dishId, memberId: active.role, text, updatedAt: time() } })
        await addActivity(tx, active, 'cookNotes', 'save', dish.name)
      }
      return active
    })
    return list(member, [dishId])
  }
}

module.exports = { createCookNotes }
