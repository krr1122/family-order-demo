// 【本文件说明】数据维护云函数 —— 用管理员权限操作 dishes 集合。
//
// 为什么需要它：小程序客户端删数据受「仅创建者可写」权限限制，
// 只能删自己创建的记录。而云端可能混有另一台设备（比如对方手机）创建的菜，
// 客户端删不掉（报 remove:fail ... Write permission）。云函数以管理员身份运行，
// 不受该限制。
//
// 用法（在小程序里 wx.cloud.callFunction 调用）：
//   { action: 'list' }                         列出全部菜品（含 _openid）
//   { action: 'deleteByName', names: ['馒头'] } 按菜名删除（可批量）
//   { action: 'setCuisine', name: 'xx', cuisine: 'home' } 改某道菜的菜系
//   { action: 'restoreDishes', dishes: [...] }  增量恢复默认菜品（管理页按钮用；
//                                               按 _id upsert，已启用的不动）
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

exports.main = async (event) => {
  const { action, names, name, cuisine, ingredients } = event || {}
  try {
    if (action === 'list') {
      const all = []
      for (let s = 0; s < 400; s += 20) {
        const p = await db.collection('dishes').skip(s).limit(20).get()
        if (!p.data.length) break
        p.data.forEach(d => all.push({
          _id: d._id, name: d.name, cuisine: d.cuisine || '',
          openid: d._openid || '(空)', create: d.createTime
        }))
      }
      return { ok: true, count: all.length, rows: all }
    }

    if (action === 'rawAdd') {
      // 造一条指定 _openid 的记录（仅用于验证数据库权限是否放开）
      const doc = event.doc || {}
      const r = await db.collection('dishes').add({ data: doc })
      return { ok: true, _id: r._id }
    }

    if (action === 'deleteByName') {
      const log = []
      for (const n of (names || [])) {
        const r = await db.collection('dishes').where({ name: n }).remove()
        log.push(`${n}: removed=${(r.stats && r.stats.removed) || 0}`)
      }
      return { ok: true, log }
    }

    if (action === 'setCuisine') {
      const r = await db.collection('dishes').where({ name }).update({ data: { cuisine } })
      return { ok: true, updated: (r.stats && r.stats.updated) || 0 }
    }

    if (action === 'setIngredients') {
      const r = await db.collection('dishes').where({ name }).update({ data: { ingredients } })
      return { ok: true, updated: (r.stats && r.stats.updated) || 0 }
    }

    if (action === 'restoreDishes') {
      // 增量恢复默认菜品 —— 供管理页「初始化默认菜品」按钮调用。
      // 语义：把默认菜单里缺的补上、被软删的打开；已启用的一律不动，
      // 绝不覆盖用户改过的 name / cuisine / price / 图片 / 食材。
      // 幂等：按 _id upsert（_id 由菜名派生，见 app.makeDishId），
      // 重复调用不会产生重复记录。
      const list = (event.dishes || []).filter(d => d && d._id)
      let created = 0, restored = 0, unchanged = 0, failed = 0
      const errors = []
      for (const d of list) {
        try {
          const cur = await db.collection('dishes').doc(d._id).get().catch(() => null)
          if (cur && cur.data) {
            if (cur.data.isActive === false) {
              await db.collection('dishes').doc(d._id).update({
                data: { isActive: true, updateTime: new Date().toISOString() }
              })
              restored++
            } else {
              unchanged++   // 已经启用的不动
            }
          } else {
            await db.collection('dishes').doc(d._id).set({
              data: {
                name: d.name,
                cuisine: d.cuisine || '',
                price: d.price || 0,
                imageBase64: '',
                imageFileId: '',
                description: '',
                ingredients: [],
                isActive: true,
                createTime: d.createTime || new Date().toISOString(),
                updateTime: new Date().toISOString()
              }
            })
            created++
          }
        } catch (e) {
          failed++
          if (errors.length < 3) errors.push(`${d.name}: ${(e && e.message) || e}`)
        }
      }
      return {
        ok: failed === 0,
        created, restored, unchanged, failed,
        total: list.length,
        msg: failed ? `有 ${failed} 道失败：${errors.join('；')}` : '',
        errors
      }
    }

    return { ok: false, msg: 'unknown action: ' + action }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
}