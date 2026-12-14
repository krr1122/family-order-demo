'use strict'
const { recipeKey } = require('./week')
const { createHash } = require('crypto')
const { createSavedMenus, cleanText, validDishId, hashId, normalized } = require('./saved-menus')
const MOMENTS = 'bubu_moments'
const FAVORITES = 'bubu_favorites'
const CHINA = 8 * 3600_000
const DAY = 86_400_000
const SLOT = ['cook', 'order']
const EXTRAS = ['drink', 'fruit', 'dessert', 'snack']
const PREFERENCES = ['any', 'mild', 'ingredient']
const MILD = /(?:^|[\s，。；、：,.!?！？;:])(?:微辣|少辣|不辣|无辣|不(?:放|加|用|含)辣椒)(?=$|[\s，。；、：,.!?！？;:])/u
const SPICY = /辣|花椒|麻椒|朝天椒|二荆条|剁椒|泡椒|青椒|红椒|尖椒|芥末/u
const mentionsSpice = (text) => SPICY.test(text.replace(new RegExp(MILD.source, 'gu'), ' '))
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
const dayAt = (ms) => new Date(ms + CHINA).toISOString().slice(0, 10)

function ingredientNames(dish) {
  return (Array.isArray(dish.ingredients) ? dish.ingredients : [])
    .map(ingredient => cleanText(typeof ingredient === 'string' ? ingredient : ingredient && ingredient.name, 100))
    .filter(Boolean)
}

function replacementReason(dish, preference, ingredient, notes = []) {
  if (preference === 'any') return '从目前在售的菜品中换了一道。'
  const ingredients = ingredientNames(dish)
  if (preference === 'ingredient') {
    return ingredients.some(name => normalized(name).includes(normalized(ingredient)))
      ? '菜谱已登记食材「' + ingredient + '」。' : ''
  }
  if (mentionsSpice(dish.name) || ingredients.some(name => SPICY.test(name))) return ''
  const description = typeof dish.description === 'string' ? dish.description : ''
  if (mentionsSpice(description) || notes.some(note => mentionsSpice(note.text))) return ''
  if (MILD.test(description)) return '菜单说明标注了少辣或不辣的做法，实际辣度以烹调为准。'
  if (notes.some(note => MILD.test(note.text))) return '备菜备注记录了少辣或不辣的做法，实际辣度以烹调为准。'
  return ingredients.length ? '已登记的食材里未识别到常见辣味调料，实际辣度以烹调为准。' : ''
}

function createSharedMenu(deps) {
  const { db, now = Date.now, time, check, invalid, fetchDoc, recordKey,
    memberOf, withTransaction, collections, addActivity, appendAssistantDishes } = deps
  const store = collections.sharedMenus || 'bubu_shared_menus'
  const docId = (member, date) => recordKey(member.pairId, 'sharedMenus', date)
  const readToday = () => dayAt(now())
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

  async function rankedMenu(member, date) {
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
      const extra = EXTRAS.includes(dish.cuisine)
      rank.push({
        id, name: dish.name, dish, likes, recently, extra,
        score: (likes === 2 ? 20 : likes * 5) + (!recently ? 10 : 0) - (extra ? 5 : 0),
        tie: hash([member.pairId, date, id])
      })
    }
    rank.sort((a, b) => b.score - a.score || a.tie.localeCompare(b.tie))
    return { rank, hasOrders: orders.length > 0, hasHistory: Boolean(orders.length || ratings.size || starred.size) }
  }

  async function build(member, date) {
    const { rank, hasOrders, hasHistory } = await rankedMenu(member, date)
    const options = []
    const count = Math.min(rank.length, 6)
    const groupSize = count <= 3 ? count : Math.ceil(count / 2)
    for (let start = 0; start < count; start += groupSize) {
      const dishes = rank.slice(start, Math.min(count, start + groupSize))
      const both = dishes.filter((dish) => dish.likes === 2).map((dish) => dish.name)
      const reasons = []
      if (both.length) reasons.push('你们都收藏或给过好评：' + both.join('、'))
      const freshCount = dishes.filter((dish) => !dish.recently).length
      if (hasOrders && freshCount) reasons.push(freshCount === dishes.length ? '最近 7 天没有这些菜的已确认点单记录' : '其中 ' + freshCount + ' 道最近 7 天没有已确认点单记录')
      if (!reasons.length) reasons.push(hasHistory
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

  async function activeDish(handle, member, id) {
    const dish = await fetchDoc(handle, collections.dishes, recordKey(member.pairId, 'dishes', id))
    return dish && dish.pairId === member.pairId && dish.isActive !== false &&
      typeof dish.name === 'string' && dish.name.trim() ? dish : null
  }
  async function eligible(handle, member, option) {
    if (!option) return false
    const rows = await Promise.all(option.dishes.map(({ id }) => activeDish(handle, member, id)))
    return rows.every(Boolean)
  }
  async function readCurrentOption(handle, member, date, id) {
    const record = await fetchDoc(handle, store, docId(member, date))
    const option = selected(record, id)
    check(record && record.pairId === member.pairId && record.date === date && option,
      'NOT_FOUND', '未找到这份双人菜单，请重新打开。')
    return { record, option }
  }

  function validCookNote(member, note) {
    return note && note.pairId === member.pairId && SLOT.includes(note.memberId) && typeof note.text === 'string'
  }
  async function currentCookNotes(tx, member, dishId) {
    const collection = collections.cookNotes
    const rows = await Promise.all(SLOT.map(slot =>
      fetchDoc(tx, collection, recordKey(member.pairId, collection, JSON.stringify([dishId, slot])))))
    return rows.filter(note => validCookNote(member, note) && note.dishId === dishId)
  }

  async function swap(event, openId, member, date) {
    const { optionId, dishId, preference } = event
    invalid(validDishId(dishId) && PREFERENCES.includes(preference))
    const ingredient = preference === 'ingredient' ? cleanText(event.ingredient, 20) : ''
    if (preference === 'ingredient') check(ingredient, 'BAD_INPUT', '请输入 1 到 20 个字的食材名称。')
    const { option: original } = await readCurrentOption(db, member, date, optionId)
    check(original.dishes.some(dish => dish.id === dishId), 'NOT_FOUND', '这道菜不在当前搭配里，请重新打开。')
    const [menu, notes] = await Promise.all([
      rankedMenu(member, date),
      preference === 'mild' ? scan(collections.cookNotes, { pairId: member.pairId }) : []
    ])
    const notesByDish = new Map()
    for (const note of notes) {
      if (!validCookNote(member, note)) continue
      const group = notesByDish.get(note.dishId) || []
      group.push(note)
      notesByDish.set(note.dishId, group)
    }
    const used = new Set(original.dishes.map(dish => dish.id))
    const candidates = menu.rank.filter(row => !used.has(row.id) &&
      replacementReason(row.dish, preference, ingredient, notesByDish.get(row.id)))
    return withTransaction(async tx => {
      const current = await memberOf(tx, openId)
      check(current.pairId === member.pairId, 'NOT_PAIRED', '情侣绑定状态已变化，请重新打开双人菜单')
      check(readToday() === date, 'BAD_DATE', '日期已变化，请重新打开双人菜单。')
      const { record, option } = await readCurrentOption(tx, current, date, optionId)
      const position = option.dishes.findIndex(dish => dish.id === dishId)
      check(position >= 0 && await eligible(tx, current, { dishes: option.dishes.filter((_, i) => i !== position) }),
        'NOT_FOUND', '这份搭配已有其他菜品不可用，请重新打开。')
      let replacement
      for (const row of candidates) {
        if (option.dishes.some(dish => dish.id === row.id)) continue
        const dish = await activeDish(tx, current, row.id)
        if (!dish) continue
        const notes = notesByDish.has(row.id) ? await currentCookNotes(tx, current, row.id) : []
        const reason = replacementReason(dish, preference, ingredient, notes)
        if (reason) {
          replacement = { id: row.id, name: dish.name, reason }
          break
        }
      }
      check(replacement, 'NO_REPLACEMENT', '目前没有符合这个条件的其他在售菜品，搭配已保留。')
      const dishes = option.dishes.map((dish, i) => i === position ? { id: replacement.id, name: replacement.name } : dish)
      const changedOptionId = hash([option.id, ...dishes.map(dish => dish.id)])
      const updated = { ...option, id: changedOptionId, dishes, reason: replacement.reason, hearts: [] }
      const options = record.options.map(other => other.id === option.id ? updated : other)
      const visibility = await Promise.all(options.map(other => other === updated || eligible(tx, current, other)))
      const visibleOptions = options.filter((_, i) => visibility[i])
      check(readToday() === date, 'BAD_DATE', '日期已变化，请重新打开双人菜单。')
      await tx.collection(store).doc(docId(current, date)).update({ data: { options } })
      await addActivity(tx, current, 'sharedMenu', 'swap', replacement.name)
      return { ...expose({ ...record, options: visibleOptions }, current), changedOptionId, replacement }
    })
  }
  const savedMenus = createSavedMenus({ ...deps, now, store, readToday, activeDish, readCurrentOption })

  return async function sharedMenu(event, openId) {
    const date = readToday()
    const member = await memberOf(db, openId)
    const id = docId(member, date)
    if (['save', 'listSaved', 'previewSaved', 'addSaved'].includes(event.op)) {
      return savedMenus(event, openId, member, date)
    }
    // 与共享菜单使用同一套评价/收藏/七天订单口径。只返回聚合信号，不生成或覆盖当天搭配。
    if (event.op === 'planner') {
      const {rank,hasHistory} = await rankedMenu(member, date)
      const items = rank.filter(r => !r.extra).map(({id,name,likes,recently,dish}) => ({
        _id:id, name, ...(event.week===true?{recipeKey:recipeKey(dish)}:{}), cuisine:dish.cuisine || 'home', likes, recently,
        minutes:dish.minutes || 0, ingredients:Array.isArray(dish.ingredients)?dish.ingredients:[]
      }))
      return {date, items, hasHistory}
    }
    if (event.op === 'get') {
      let record = await fetchDoc(db, store, id)
      if (!record) {
        const candidate = await build(member, date)
        record = await withTransaction(async (tx) => {
          const current = await memberOf(tx, openId)
          check(current.pairId === member.pairId, 'NOT_PAIRED', '情侣绑定状态已变化，请重新打开双人菜单')
          const winner = await fetchDoc(tx, store, id)
          if (winner) return winner
          // 默认菜单还未完成初始化时，不写入空搭配。
          if (candidate.options.length) await tx.collection(store).doc(id).set({ data: candidate })
          return candidate
        })
      }
      check(record.pairId === member.pairId, 'NOT_FOUND', '未找到今天的双人菜单')
      const decisions = await Promise.all(record.options.map((option) => eligible(db, member, option)))
      return expose({ ...record, options: record.options.filter((_, i) => decisions[i]) }, member)
    }
    invalid(['heart', 'add', 'swap'].includes(event.op) && hashId(event.optionId))
    if (event.op === 'swap') return swap(event, openId, member, date)
    if (event.op === 'heart') {
      invalid(typeof event.liked === 'boolean')
      return withTransaction(async (tx) => {
        const current = await memberOf(tx, openId)
        check(current.pairId === member.pairId, 'NOT_PAIRED', '情侣绑定状态已变化，请重新打开双人菜单')
        const { record, option } = await readCurrentOption(tx, current, date, event.optionId)
        check(await eligible(tx, current, option), 'NOT_FOUND', '菜单有菜品不可用，请重新打开')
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
    const { option } = await readCurrentOption(db, member, date, event.optionId)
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
