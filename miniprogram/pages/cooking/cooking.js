// 【本文件说明】
// // 做菜页逻辑：按日期+餐次取订单，把各道菜的 ingredients 去重汇总成买菜清单。
// 【1.4.0 变更】onLoad 里算 navBarHeight。
const app = getApp()

function pad2(n) { return n < 10 ? '0' + n : '' + n }

// 生成 yyyy-MM-dd（与点单页的日期格式保持一致）
function dateStr(offsetDays) {
  var d = new Date()
  d.setDate(d.getDate() + (offsetDays || 0))
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

var DAY_LABELS = ['今天', '明天', '后天']
// key 沿用 breakfast 是为了兼容历史数据，界面上叫「午餐」
var MEALS = [
  { key: 'breakfast', title: '午餐', emoji: '🍚' },
  { key: 'dinner', title: '晚餐', emoji: '🌙' }
]

Page({
  data: {
    navBarHeight: 64,   // 自定义导航栏高度（状态栏+44px）
    offset: 0,
    dayLabels: DAY_LABELS,
    dateText: '',
    meals: [],
    ingredients: [],
    totalDishes: 0,
    hasIngredients: false,
    loading: true
  },

  onLoad() {
    // 自定义导航栏高度 = 状态栏 + 44px（微信标准）
    try {
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
      this.setData({ navBarHeight: (info.statusBarHeight || 20) + 44 })
    } catch (e) {}
    this.refresh()
  },

  onShow() {
    this.refresh()
  },

  onPullDownRefresh() {
    this.refresh()
    wx.stopPullDownRefresh()
  },

  // 切换 今天 / 明天 / 后天
  switchDay(e) {
    var offset = Number(e.currentTarget.dataset.offset)
    if (offset === this.data.offset) return
    this.setData({ offset: offset }, this.refresh)
  },

  // 读当天的点单，汇总「要做的菜」和「要买的食材」
  refresh() {
    var offset = this.data.offset
    var ds = dateStr(offset)

    var orders = wx.getStorageSync('orders') || []
    var dishes = wx.getStorageSync('dishes') || []
    var dishMap = {}
    dishes.forEach(function (d) { if (d._id) dishMap[d._id] = d })

    var dayOrders = orders.filter(function (o) { return o.date === ds })
    var picked = wx.getStorageSync('shoppingPicked') || {}

    var meals = []
    var ingCount = {}
    var totalDishes = 0

    MEALS.forEach(function (m) {
      var seen = {}
      var list = []
      dayOrders.forEach(function (o) {
        if (o.mealType !== m.key) return
        var arr = o.dishes || []
        arr.forEach(function (item) {
          var nm = item.name || ''
          if (!nm || seen[nm]) return
          seen[nm] = true
          list.push({ name: nm })
          totalDishes++
          // 从菜品表里找这道菜的食材
          var d = dishMap[item.dishId]
          var ings = (d && d.ingredients) ? d.ingredients : []
          ings.forEach(function (ing) {
            var t = String(ing || '').trim()
            if (!t) return
            ingCount[t] = (ingCount[t] || 0) + 1
          })
        })
      })
      if (list.length) meals.push({ key: m.key, title: m.title, emoji: m.emoji, dishes: list })
    })

    var ingredients = Object.keys(ingCount).map(function (k) {
      return { name: k, count: ingCount[k], picked: !!picked[k] }
    }).sort(function (a, b) { return b.count - a.count })

    this.setData({
      dateText: ds,
      meals: meals,
      ingredients: ingredients,
      totalDishes: totalDishes,
      hasIngredients: ingredients.length > 0,
      loading: false
    })
  },

  // 勾掉「已买到」
  togglePick(e) {
    var name = e.currentTarget.dataset.name
    var picked = wx.getStorageSync('shoppingPicked') || {}
    picked[name] = !picked[name]
    wx.setStorageSync('shoppingPicked', picked)
    var ingredients = this.data.ingredients.map(function (x) {
      if (x.name === name) x.picked = !!picked[name]
      return x
    })
    this.setData({ ingredients: ingredients })
  },

  clearPicked() {
    wx.removeStorageSync('shoppingPicked')
    var ingredients = this.data.ingredients.map(function (x) { x.picked = false; return x })
    this.setData({ ingredients: ingredients })
  },

  goManage() {
    wx.switchTab({ url: '/pages/dish-manage/dish-manage' })
  },

  goHome() {
    wx.reLaunch({ url: '/pages/home/home' })
  }
})
