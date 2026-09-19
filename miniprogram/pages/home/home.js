const app = getApp()

Page({
  data: {},

  onLoad() {
    if (!app.globalData.privacyAgreed) {
      this.showPrivacyModal()
    }
  },

  // 隐私协议（与菜单页保持一致）
  showPrivacyModal() {
    wx.showModal({
      title: '隐私保护提示',
      content: '一二布布厨房将使用以下信息为您服务：\n\n1. 云数据库：存储菜品和订单数据\n2. 云存储：存储菜品图片\n3. 设备标识：区分不同用户\n4. 内容安全：通过微信官方API检测发布内容合规性\n\n数据仅存储于您的微信云开发环境中，不会用于任何商业目的。',
      confirmText: '同意',
      cancelText: '拒绝',
      success: function (res) {
        if (res.confirm) { app.agreePrivacy() } else { app.rejectPrivacy() }
      }
    })
  },

  // 我来做菜 —— 看今天做什么、要买什么
  goCooking() {
    wx.navigateTo({ url: '/pages/cooking/cooking' })
  },

  // 我来点菜 —— 翻菜单挑今天想吃的
  goOrder() {
    wx.switchTab({ url: '/pages/index/index' })
  }
})
