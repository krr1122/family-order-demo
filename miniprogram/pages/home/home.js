const app = getApp()
const DAILY_REFRESH_MS = 15000

function todayKey() {
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate())
}

const SIGNED_IN_KEY = 'coupleSignedInV2'

Page({
  data: {
    cloudConfigured: false, account: null, statusText: '本机体验', accountTop: 24,
    assignment: null, cookKnown: false, cookBusy: false, cookError: ''
  },

  onLoad() {
    const { statusBarHeight = 20, safeArea } = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
    const safeTop = Math.max(statusBarHeight, safeArea ? safeArea.top : 0)
    const capsule = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect()
    const alignedTop = capsule && capsule.height > 0 ? capsule.top + (capsule.height - 44) / 2 : safeTop + 4
    this.setData({ accountTop: Math.max(safeTop, Math.round(alignedTop)) })
  },

  onShow() {
    this._visible = true
    const cloudConfigured = !!app.globalData.cloudConfigured
    const account = cloudConfigured ? app.getAccount() : null
    this.renderAccount(cloudConfigured, account)
    if (cloudConfigured && app.globalData.privacyAgreed && wx.getStorageSync(SIGNED_IN_KEY)) {
      if (account && account.paired) this.refreshCook()
      const generation = this._generation
      app.coupleAction('status').then(({ account }) => {
        if (!this._visible || generation !== this._generation) return
        this.renderAccount(cloudConfigured, account)
        if (account && account.paired) this.refreshCook()
      }).catch(() => {
        if (this._visible && generation === this._generation && !this.data.account) {
          this.renderAccount(cloudConfigured, null, '暂时无法刷新')
        }
      })
      clearInterval(this._timer)
      this._timer = setInterval(() => this.refreshCook(), DAILY_REFRESH_MS)
    }
  },

  onHide() { this.stopRefresh() },
  onUnload() { this.stopRefresh() },

  stopRefresh() {
    this._visible = false
    this._generation = (this._generation || 0) + 1
    clearInterval(this._timer)
    this._timer = null
  },

  renderAccount(cloudConfigured, account, statusOverride) {
    const statusText = statusOverride || (!cloudConfigured ? '本机体验' :
      account && account.paired ? '已绑定 · ' + account.displayName + ' 与 ' + account.partnerDisplayName :
      account ? '已登录 · 待绑定' : '未登录')
    const changedPair = !account || !this.data.account || account.pairId !== this.data.account.pairId
    if (changedPair) {
      this._cookRequest = (this._cookRequest || 0) + 1
      this._cookDate = ''
      this.setData({ assignment: null, cookKnown: false, cookBusy: false, cookError: '' })
    }
    this.setData({ cloudConfigured, account, statusText })
  },

  refreshCook() {
    if (!this._visible || !this.data.account || !this.data.account.paired || this.data.cookBusy) return
    return this.updateCook('get')
  },

  selectCook(event) {
    const account = this.data.account
    if (!account || !account.paired || this.data.cookBusy) return
    const memberId = event.currentTarget.dataset.member
    if (!memberId || (memberId !== account.memberId && memberId !== account.partnerMemberId)) return
    return this.updateCook('set', memberId)
  },

  async updateCook(op, memberId) {
    const date = todayKey()
    if (date !== this._cookDate) {
      this._cookDate = date
      this.setData({ assignment: null, cookKnown: false })
    }
    const request = this._cookRequest = (this._cookRequest || 0) + 1
    if (op === 'set') this.setData({ cookBusy: true })
    try {
      const payload = { date, op }
      if (memberId) payload.memberId = memberId
      const result = await app.coupleAction('dailyCook', payload)
      if (request !== this._cookRequest) return
      if (date === todayKey()) this.setData({ assignment: result.assignment || null, cookKnown: true, cookError: '' })
    } catch (err) {
      if (request === this._cookRequest) this.setData({ cookError: err.message || '暂时无法同步做饭安排' })
    } finally {
      if (op === 'set' && request === this._cookRequest) this.setData({ cookBusy: false })
    }
  },

  ensurePrivacy(next) {
    if (app.globalData.privacyAgreed) { next(); return }
    wx.showModal({
      title: '隐私保护提示',
      content: '登录时会使用微信小程序身份标识。绑定后，双方可查看共享菜单、订单、做饭安排和厨房操作记录。在情侣空间发布的菜品评价、心情与爱心也对双方可见。菜品图片存于云存储，发布内容可能通过微信官方 API 检测。不绑定时不会共享厨房数据。',
      confirmText: '同意继续',
      cancelText: '拒绝',
      success: ({ confirm }) => {
        if (confirm) { app.agreePrivacy(); next() } else { app.rejectPrivacy() }
      }
    })
  },

  openAccount() { wx.switchTab({ url: '/pages/account/account' }) },

  openCouple() {
    this.ensurePrivacy(() => wx.navigateTo({ url: '/pages/couple/couple' }))
  },

  openMoments() {
    if (!this.data.account || !this.data.account.paired) {
      this.openCouple()
      return
    }
    this.ensurePrivacy(() => wx.navigateTo({ url: '/pages/moments/moments' }))
  },

  openRole(event) {
    const role = event.currentTarget.dataset.role
    if (role !== 'cook' && role !== 'order') return
    const { account, cloudConfigured } = this.data
    if (cloudConfigured && (!account || !account.paired)) {
      this.openCouple()
      return
    }
    this.ensurePrivacy(() => {
      if (role === 'cook') wx.navigateTo({ url: '/pages/cooking/cooking' })
      else wx.switchTab({ url: '/pages/index/index' })
    })
  }
})
