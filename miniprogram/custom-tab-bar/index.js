// 【本文件说明】
// // 自定义底部导航。含「点单」待办红点逻辑 refreshBadge()：
// 有今天及以后、且未确认的订单就亮红点。
Component({
  data: {
    selected: 0,
    // 「点单」上的待办红点：有未确认的点单时亮起
    showOrderDot: false,
    list: [
      {
        pagePath: "/pages/index/index",
        text: "菜单",
        icon: "📋",
        iconActive: "📋"
      },
      {
        pagePath: "/pages/order/order",
        text: "点单",
        icon: "✏️",
        iconActive: "✅"
      },
      {
        pagePath: "/pages/weekly/weekly",
        text: "周报",
        icon: "📅",
        iconActive: "📅"
      },
      {
        pagePath: "/pages/dish-manage/dish-manage",
        text: "管理",
        icon: "⚙️",
        iconActive: "⚙️"
      },
      {
        pagePath: "/pages/account/account",
        text: "我的",
        icon: "👤",
        iconActive: "👤"
      }
    ]
  },

  // 页面显示时刷新红点（不用每个页面单独写）
  pageLifetimes: {
    show() {
      this.refreshBadge()
    }
  },

  lifetimes: {
    attached() {
      this.refreshBadge()
    }
  },

  methods: {
    switchTab(e) {
      const data = e.currentTarget.dataset
      const url = data.path
      wx.switchTab({ url })
    },

    // 有「今天或以后 + 还没被做饭的人确认」的点单，就亮红点
    refreshBadge() {
      var orders = getApp().getStorageSync('orders') || []
      var d = new Date()
      var m = d.getMonth() + 1
      var day = d.getDate()
      var today = d.getFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day)
      var hasPending = false
      for (var i = 0; i < orders.length; i++) {
        var o = orders[i]
        if (o && !o.confirmed && o.date && o.date >= today) {
          hasPending = true
          break
        }
      }
      if (this.data.showOrderDot !== hasPending) {
        this.setData({ showOrderDot: hasPending })
      }
    }
  }
})
