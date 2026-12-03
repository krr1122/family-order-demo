const app = getApp()
const SIGNED_IN_KEY = 'coupleSignedInV2'
const AVATARS = [
  { id: 'bubu', name: '布布', src: '/images/avatars/bubu.jpg' },
  { id: 'yier', name: '一二', src: '/images/avatars/yier.jpg' }
]
const avatarFor = (id) => AVATARS.find((a) => a.id === id)
const EMPTY_PHONE = { enabled: false, bound: false, masked: '' }

const PHONE_ERRORS = {
  PHONE_DISABLED: '当前小程序尚未开通手机号授权，其他功能仍可照常使用。',
  BAD_PHONE_CODE: '这次授权已失效，请重新点击授权按钮。',
  PHONE_AUTH_FAILED: '微信未能完成手机号授权，请稍后重试。',
  NOT_LOGGED_IN: '微信登录状态暂不可用，请重新登录。'
}

function calendarDate(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return date.getFullYear() + '年' + (date.getMonth() + 1) + '月' + date.getDate() + '日'
}

// Keep the identity/phone returned by the cloud out of the partner profile.
function publicView(account) {
  if (!account) return null
  const paired = !!account.paired
  const partnerDisplayName = paired && typeof account.partnerDisplayName === 'string' ? account.partnerDisplayName.trim() : ''
  return {
    displayName: typeof account.displayName === 'string' ? account.displayName : '',
    paired,
    partnerDisplayName,
    partnerInitial: paired ? (Array.from(partnerDisplayName)[0] || '伴') : '',
    pairedDate: paired ? calendarDate(account.pairedAt) : '',
    ...(avatarFor(account.avatarChoice) ? { avatarChoice: account.avatarChoice } : {}),
    ...(paired && avatarFor(account.partnerAvatarChoice) ? { partnerPortrait: avatarFor(account.partnerAvatarChoice).src } : {})
  }
}

function phoneView(phone) {
  if (!phone) return EMPTY_PHONE
  const mask = typeof phone.masked === 'string' ? phone.masked.trim() : ''
  const safeMask = /^[+0-9*＊•·\s()-]{3,24}$/.test(mask) && (mask.match(/[*＊•·]/g) || []).length >= 2 &&
    (mask.match(/[0-9]/g) || []).length <= 10
  return {
    enabled: !!phone.enabled,
    bound: !!phone.bound,
    masked: phone.bound && safeMask ? mask : ''
  }
}

Page({
  data: {
    cloudConfigured: false, signedIn: false, account: null, phone: EMPTY_PHONE, avatarOptions: AVATARS,
    phoneKnown: false, busy: false, working: '', error: '', editing: false, nameDraft: ''
  },

  onShow() {
    this._visible = true
    const tabBar = typeof this.getTabBar === 'function' && this.getTabBar()
    if (tabBar) tabBar.setData({ selected: 4 })
    const cloudConfigured = !!app.globalData.cloudConfigured
    const signedIn = cloudConfigured && !!wx.getStorageSync(SIGNED_IN_KEY)
    if (!signedIn) this.resetView()
    this.setData({ cloudConfigured, signedIn })
    if (signedIn) {
      const cached = publicView(app.getAccount())
      if (cached) this.setData({ account: cached })
      return this.refresh()
    }
  },

  onHide() { this._visible = false },
  onUnload() { this._visible = false },

  resetView() {
    this.setData({
      signedIn: false, account: null, phone: EMPTY_PHONE, phoneKnown: false,
      busy: false, working: '', error: '', editing: false, nameDraft: ''
    })
  },

  showPrivacy(next) {
    if (app.globalData.privacyAgreed) return next()
    wx.showModal({
      title: '微信登录与隐私',
      content: '登录时使用微信提供的小程序身份标识，不需要公开微信昵称或头像。绑定情侣后，厨房名字及共享厨房记录会对搭档可见。手机号授权是可选的，手机号不会向搭档展示。',
      confirmText: '同意登录',
      cancelText: '取消',
      success: ({ confirm }) => {
        if (confirm) {
          app.agreePrivacy()
          return next()
        }
      }
    })
  },

  login() {
    if (!this.data.cloudConfigured || this.data.signedIn || this.data.busy) return
    return this.showPrivacy(() => this.run('login', async () => {
      const { account } = await app.coupleAction('status')
      if (!account || !account.openId) throw new Error('微信登录未完成，请重试。')
      wx.setStorageSync(SIGNED_IN_KEY, true)
      const view = publicView(account)
      this.setData({ signedIn: true, account: view, phoneKnown: false })
      await this.loadAccountInfo()
    }))
  },

  async loadAccountInfo() {
    const result = await app.coupleAction('accountInfo')
    this.renderInfo(result)
  },

  renderInfo(result) {
    const phoneKnown = !!(result.phone && typeof result.phone.enabled === 'boolean')
    const updates = { phoneKnown, phone: phoneView(result.phone) }
    const account = publicView(result.account)
    if (account) updates.account = account
    this.setData(updates)
  },

  refresh() {
    if (!this.data.signedIn || !this.data.cloudConfigured) return
    return this.run('refresh', () => this.loadAccountInfo())
  },

  async onPullDownRefresh() {
    try { await this.refresh() } finally { wx.stopPullDownRefresh() }
  },

  editName() {
    if (!this.data.account || this.data.busy) return
    this.setData({ editing: true, nameDraft: this.data.account.displayName, error: '' })
  },

  inputName(event) { this.setData({ nameDraft: event.detail.value }) },
  cancelEdit() { this.setData({ editing: false, nameDraft: '' }) },

  saveName() {
    if (!this.data.signedIn) return
    const displayName = this.data.nameDraft.trim()
    if (!displayName || Array.from(displayName).length > 20) {
      this.setData({ error: '厨房名字需要 1 到 20 个字符。' })
      return
    }
    return this.run('profile', async () => {
      const result = await app.coupleAction('profile', { displayName })
      const account = publicView(result.account)
      if (!account) throw new Error('暂时无法保存名字，请重试。')
      // General profile responses may not carry pairedAt; keep the verified date.
      if (account.paired && !account.pairedDate && this.data.account && this.data.account.paired) {
        account.pairedDate = this.data.account.pairedDate
      }
      this.setData({ account, editing: false, nameDraft: '' })
      if (this._visible) wx.showToast({ title: '名字已保存', icon: 'success' })
    })
  },

  chooseAvatar(event) {
    const option = avatarFor(event.currentTarget.dataset.avatar)
    if (!this.data.signedIn || !this.data.account || this.data.busy || !option ||
        option.id === this.data.account.avatarChoice) return
    return this.run('avatar', async () => {
      const result = await app.coupleAction('avatar', { avatarChoice: option.id })
      const account = publicView(result.account)
      if (!account || account.avatarChoice !== option.id) throw new Error('未能保存头像，请重试。')
      this.setData({ account })
      if (this._visible) wx.showToast({ title: '头像已更新', icon: 'success' })
    })
  },

  authorizePhone(event) {
    if (!this.data.signedIn || !this.data.phoneKnown || !this.data.phone.enabled || this.data.busy) return
    const detail = (event && event.detail) || {}
    // A client-supplied phone number or older encrypted data is not accepted.
    if (typeof detail.code !== 'string' || !detail.code.trim()) {
      this.setData({ error: '未完成微信手机号授权。你可以继续使用情侣厨房，也可以再试一次。' })
      return
    }
    return this.run('bindPhone', async () => {
      const result = await app.coupleAction('bindPhone', { code: detail.code })
      this.renderInfo(result)
      if (this._visible) wx.showToast({ title: '手机号已绑定', icon: 'success' })
    })
  },

  confirmUnbind() {
    if (!this.data.signedIn || !this.data.phone.bound || this.data.busy) return
    wx.showModal({
      title: '解除手机号绑定？',
      content: '仅解除你账号上的手机号绑定，不会影响情侣关系、菜单或订单。',
      confirmText: '解除绑定',
      cancelText: '取消',
      success: ({ confirm }) => {
        if (!confirm) return
        return this.run('unbindPhone', async () => {
          const result = await app.coupleAction('unbindPhone')
          this.renderInfo(result)
          if (this._visible) wx.showToast({ title: '手机号已解绑', icon: 'success' })
        })
      }
    })
  },

  confirmLogout() {
    if (!this.data.signedIn || this.data.busy) return
    wx.showModal({
      title: '退出小程序登录？',
      content: '只退出此设备上的小程序登录。不会解除手机号或情侣绑定，也不会删除共享记录。',
      confirmText: '退出登录',
      cancelText: '取消',
      success: ({ confirm }) => {
        if (!confirm) return
        return this.run('logout', async () => {
          await app.clearSession()
          this.resetView()
          wx.reLaunch({ url: '/pages/home/home' })
        })
      }
    })
  },

  openCouple() {
    if (!this.data.signedIn || this.data.busy) return
    wx.navigateTo({ url: '/pages/couple/couple' })
  },

  goHome() { wx.reLaunch({ url: '/pages/home/home' }) },

  async run(working, run) {
    if (this._working) return
    this._working = true
    this.setData({ working, busy: true, error: '' })
    try {
      await run()
    } catch (err) {
      const generic = PHONE_ERRORS[err.code]
      const phoneAction = working === 'bindPhone' || working === 'unbindPhone'
      const message = generic || (phoneAction ? '暂时无法更改手机号绑定，请稍后重试。' :
        (working === 'refresh' || working === 'login' && this.data.signedIn) ? '暂时无法刷新账号信息，下拉可重试。' :
          err.message || '操作未完成，请稍后重试。')
      this.setData({ error: message })
    } finally {
      this._working = false
      this.setData({ busy: false, working: '' })
    }
  }
})
