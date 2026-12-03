const app = getApp()
const SIGNED_IN_KEY = 'coupleSignedInV2'
const ACTIVITY_REFRESH_MS = 15000
const REFRESH_CONFLICT = '正在处理上一步，请稍候'

const ENTITY_NAMES = { dishes: '菜品', orders: '点单', notifications: '厨房通知', pair: '情侣关系', dish: '菜品', order: '点单', couple: '情侣关系', shopping: '采购清单', sharedMenu: '双人菜单', cookNotes: '做菜备注', dailyCook: '做饭安排' }
const OPERATION_NAMES = { add: '添加了', set: '保存了', update: '更新了', save: '保存了', heart: '给这个搭配点了爱心', unheart: '取消了搭配爱心', remove: '删除了', create: '创建了', confirm: '确认了', join: '绑定了', restore: '恢复了', cancel: '取消了', pick: '勾选了', unpick: '取消勾选了', clear: '清空了', assign: '设置了', change: '更改了' }

function toTime(value) {
  const time = value && typeof value === 'object' && !(value instanceof Date)
    ? new Date(value.$date !== undefined ? value.$date : value.seconds * 1000)
    : new Date(value)
  if (!value || !Number.isFinite(time.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  const clock = pad(time.getHours()) + ':' + pad(time.getMinutes())
  return (time.getMonth() + 1) + '月' + time.getDate() + '日 ' + clock
}

function displayActivity(items) {
  return (Array.isArray(items) ? items : []).map((item, index) => {
    const actor = item.actorName || '厨房成员'
    const fallback = (OPERATION_NAMES[item.operation] || '操作了') + (ENTITY_NAMES[item.entity] || '厨房记录')
    const detail = typeof item.summary === 'string' ? item.summary.trim() : ''
    const spaceOps = { favorite: '喜欢了菜品', unfavorite: '取消喜欢菜品', review: '评价了菜品',
      mood: '留了一条心情', like: '给搭档点了爱心', unlike: '取消了爱心' }
    const menuOps = { heart: '给晚餐搭配点了爱心', unheart: '取消了晚餐搭配的爱心' }
    const action = item.entity === 'space' ? spaceOps[item.operation] || '更新了情侣空间' :
      item.entity === 'sharedMenu' ? menuOps[item.operation] || '更新了双人菜单' : fallback
    const completeSummary = item.entity === 'pair'
    const summary = !detail ? action : completeSummary ? detail : action + '：' + detail
    return {
      key: item._id || 'activity-' + index,
      actor,
      time: toTime(item.createdAt),
      summary
    }
  })
}

Page({
  data: {
    cloudConfigured: false, account: null, displayNameInput: '', editingName: false,
    code: '', inviteCode: '', inviteExpiry: '', inviteValid: false,
    busy: false, refreshing: false, error: '', items: [], activityLoaded: false
  },

  onShow() {
    this._active = true
    const cloudConfigured = !!app.globalData.cloudConfigured
    this.setData({ cloudConfigured })
    if (!cloudConfigured || !app.globalData.privacyAgreed) return
    if (wx.getStorageSync(SIGNED_IN_KEY)) this.refreshStatus()
    this._timer = setInterval(() => {
      if (!this._active) return
      this.updateExpiry()
      if (this.data.account) this.refreshStatus(true)
    }, ACTIVITY_REFRESH_MS)
  },

  onHide() { this.stopTimer() },
  onUnload() { this.stopTimer() },

  stopTimer() {
    this._active = false
    clearInterval(this._timer)
    this._timer = null
  },

  renderAccount(account) {
    const paired = !!(account && account.paired)
    const differentPair = !account || !this.data.account || account.pairId !== this.data.account.pairId
    const data = {
      account: account || null
    }
    if (!paired || differentPair) {
      data.items = []
      data.activityLoaded = false
    }
    if (paired) {
      this._expiresAt = 0
      Object.assign(data, { inviteCode: '', inviteExpiry: '', inviteValid: false, code: '' })
    }
    this.setData(data)
  },

  async refreshStatus(silent = false) {
    if (!this.data.cloudConfigured || this._inFlight || !app.globalData.privacyAgreed) return
    this._inFlight = true
    if (!silent) this.setData({ refreshing: true, error: '' })
    try {
      const result = await app.coupleAction('status')
      if (!this._active) return
      this.renderAccount(result.account)
      if (result.account && result.account.paired) await this.fetchActivity()
      if (this._active) this.setData({ error: '' })
    } catch (err) {
      if (this._active) this.setData({ error: err.message || '暂时无法刷新厨房状态' })
    } finally {
      this._inFlight = false
      this.setData({ refreshing: false })
    }
  },

  async fetchActivity() {
    const result = await app.coupleAction('activity')
    if (this._active && this.data.account && this.data.account.paired) {
      this.setData({ items: displayActivity(result.items), activityLoaded: true })
    }
  },

  login() {
    if (!app.globalData.privacyAgreed) {
      this.setData({ error: '请先返回首页同意隐私提示，再登录。' })
      return
    }
    return this.runAction(async () => {
      const result = await app.coupleAction('status')
      if (!result.account || !result.account.openId) throw new Error('微信登录未成功，请重试。')
      wx.setStorageSync(SIGNED_IN_KEY, true)
      this.renderAccount(result.account)
      if (result.account.paired) await this.fetchActivity()
    })
  },

  createInvite() {
    if (!this.data.account || this.data.account.paired) return
    return this.runAction(async () => {
      const result = await app.coupleAction('invite')
      if (!result.code) throw new Error('未能生成邀请码，请重试。')
      if (result.account) this.renderAccount(result.account)
      this._expiresAt = typeof result.expiresAt === 'number' ? result.expiresAt : Date.parse(result.expiresAt)
      this.setData({ inviteCode: result.code, inviteExpiry: toTime(result.expiresAt) })
      this.updateExpiry()
    })
  },

  updateExpiry() {
    if (!this.data.inviteCode) return
    const valid = Number.isFinite(this._expiresAt) ? Date.now() < this._expiresAt : true
    if (valid !== this.data.inviteValid) this.setData({ inviteValid: valid })
  },

  copyInvite() {
    this.updateExpiry()
    if (!this.data.inviteValid || !this.data.inviteCode) return
    wx.setClipboardData({ data: this.data.inviteCode })
  },

  inputCode(event) {
    this.setData({ code: event.detail.value })
  },

  joinInvite() {
    if (!this.data.account || this.data.account.paired) return
    const code = this.data.code.trim()
    if (!code) {
      this.setData({ error: '请先输入搭档发来的邀请码。' })
      return
    }
    return this.runAction(async () => {
      const result = await app.coupleAction('join', { code })
      if (!result.account || !result.account.paired) throw new Error('绑定尚未完成，请重试。')
      this.renderAccount(result.account)
      wx.showToast({ title: '绑定成功', icon: 'success' })
      await this.fetchActivity()
    })
  },

  async runAction(work) {
    if (this._inFlight) {
      wx.showToast({ title: REFRESH_CONFLICT, icon: 'none' })
      return
    }
    this._inFlight = true
    this.setData({ busy: true, error: '' })
    try {
      await work()
    } catch (err) {
      if (this._active) this.setData({ error: err.message || '操作失败，请稍后重试' })
    } finally {
      this._inFlight = false
      this.setData({ busy: false })
    }
  },

  refresh() { return this.refreshStatus() },

  async onPullDownRefresh() {
    try {
      if (wx.getStorageSync(SIGNED_IN_KEY)) await this.refreshStatus()
    } finally {
      wx.stopPullDownRefresh()
    }
  },

  editDisplayName() {
    if (!this.data.account) return
    this.setData({ editingName: true, displayNameInput: this.data.account.displayName || '', error: '' })
  },

  inputDisplayName(event) {
    this.setData({ displayNameInput: event.detail.value })
  },

  cancelDisplayName() {
    this.setData({ editingName: false, displayNameInput: '' })
  },

  saveDisplayName() {
    const displayName = this.data.displayNameInput.trim()
    if (!displayName || Array.from(displayName).length > 20) {
      this.setData({ error: '请输入 1 到 20 个字符作为你的厨房名字。' })
      return
    }
    return this.runAction(async () => {
      const { account } = await app.coupleAction('profile', { displayName })
      if (!account) throw new Error('未能更新名字，请重试。')
      this.renderAccount(account)
      this.cancelDisplayName()
      wx.showToast({ title: '名字已保存', icon: 'success' })
      if (account.paired) await this.fetchActivity()
    })
  },

  goHome() { wx.reLaunch({ url: '/pages/home/home' }) }
})
