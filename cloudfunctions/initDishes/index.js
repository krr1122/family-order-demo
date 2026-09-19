// 【本文件说明】
// // 云函数：手动初始化云端菜单（一般用不到，冷启动会自动建）。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

exports.main = async (event, context) => {
  // 注意：这份菜单要与 miniprogram/config/menu.js 保持一致。
  // 正常流程下本函数不需要调用 —— 第一台设备打开小程序时，
  // 会自动把本地默认菜单补传到云端；这里只是手动重置云端菜单的兜底。
  const defaultDishes = {
    breakfast: ['包子', '饺子', '馒头', '水果', '酸奶'],
    dinner: ['回锅肉', '营养炖鸡', '青椒肉丝', '猪肚炖鸡', '鹌鹑蛋红烧肉', '糖醋排骨', '营养炖排骨']
  }

  const now = new Date().toISOString()
  const results = []

  // 检查是否已有数据
  const existing = await db.collection('dishes').count()
  if (existing.total > 0) {
    return { success: false, message: '数据库中已有菜品数据，跳过初始化' }
  }

  // 添加早餐
  for (const name of defaultDishes.breakfast) {
    const res = await db.collection('dishes').add({
      data: {
        name,
        category: 'breakfast',
        price: 0,
        imageFileId: '',
        description: '',
        isActive: true,
        createTime: now
      }
    })
    results.push({ name, id: res._id })
  }

  // 添加晚餐
  for (const name of defaultDishes.dinner) {
    const res = await db.collection('dishes').add({
      data: {
        name,
        category: 'dinner',
        price: 0,
        imageFileId: '',
        description: '',
        isActive: true,
        createTime: now
      }
    })
    results.push({ name, id: res._id })
  }

  return {
    success: true,
    message: `成功初始化 ${results.length} 个菜品`,
    dishes: results
  }
}
