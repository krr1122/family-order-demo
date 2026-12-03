const app = getApp()
const blank = () => ({
  cookNotesOpen: false, cookNotesLoading: false, cookNotesDishes: [], cookNotesDishIndex: 0,
  cookNotesDishId: '', cookNotesDishName: '', cookNotesDraft: '', cookNotesRows: [],
  cookNotesMine: false, cookNotesError: '', cookNotesBusy: false
})

function format(row) {
  const date = new Date(row.updatedAt)
  const dateLabel = Number.isFinite(date.getTime()) ? [date.getMonth() + 1, date.getDate()].join('/') : ''
  return { ...row, dateLabel }
}

module.exports = {
  data: blank(),
  methods: {
    resetCookNotes() {
      this._cookNotesRequest = null
      this.setData(blank())
    },
    async openCookNotes() {
      const account = app.getAccount()
      if (!account || !account.paired || this.data.cookNotesBusy || this.data.cookNotesLoading) return
      if (this._cookNotesScope !== account.pairId + ':' + account.memberId) {
        this._cookNotesScope = account.pairId + ':' + account.memberId
        this.resetCookNotes()
      }
      this.setData({ cookNotesOpen: true, cookNotesLoading: true, cookNotesError: '' })
      const key = this._cookNotesRequest = {}
      try {
        const rows = await app.fetchAllCloudDishes(app.globalData.db)
        if (!this.cookNotesCurrent(key)) return
        const dishes = rows.filter(d => d.isActive !== false).map(d => ({ id: d._id, name: d.name }))
        const index = dishes.findIndex(d => d.id === this.data.cookNotesDishId)
        this.setData({ cookNotesDishes: dishes })
        if (index >= 0) {
          this.setData({ cookNotesDishIndex: index })
          await this.loadCookNotesDetail()
        } else this.setData({ cookNotesDishIndex: 0, cookNotesDishId: '', cookNotesDishName: '', cookNotesRows: [], cookNotesDraft: '', cookNotesMine: false })
      } catch (err) {
        if (this.cookNotesCurrent(key)) this.setData({ cookNotesError: err.message || '未能加载菜单' })
      } finally {
        if (this.cookNotesCurrent(key)) this.setData({ cookNotesLoading: false })
      }
    },
    closeCookNotes() {
      if (this.data.cookNotesBusy) return
      this._cookNotesRequest = null
      this.setData({ cookNotesOpen: false, cookNotesLoading: false })
    },
    cookNotesCurrent(key) {
      const account = app.getAccount()
      return this._cookNotesRequest === key && this.data.cookNotesOpen &&
        account && account.paired && (account.pairId + ':' + account.memberId) === this._cookNotesScope
    },
    async selectCookNoteDish(event) {
      if (this.data.cookNotesBusy || this.data.cookNotesLoading) return
      const index = Number(event.detail.value)
      const dish = this.data.cookNotesDishes[index]
      if (!dish) return
      this.setData({ cookNotesDishIndex: index, cookNotesDishId: dish.id, cookNotesDishName: dish.name, cookNotesDraft: '', cookNotesRows: [], cookNotesMine: false })
      return this.loadCookNotesDetail()
    },
    async loadCookNotesDetail() {
      const dishId = this.data.cookNotesDishId
      if (!dishId) return
      const key = this._cookNotesRequest = {}
      this.setData({ cookNotesLoading: true, cookNotesError: '' })
      try {
        const result = await app.coupleAction('cookNotes', { op: 'list', dishIds: [dishId] })
        if (this.cookNotesCurrent(key)) this.renderCookNoteRows(result.notes)
      } catch (err) {
        if (this.cookNotesCurrent(key)) this.setData({ cookNotesError: err.message || '未能加载做菜备注' })
      } finally {
        if (this.cookNotesCurrent(key)) this.setData({ cookNotesLoading: false })
      }
    },
    renderCookNoteRows(rows) {
      const data = (Array.isArray(rows) ? rows : []).map(format)
      const mine = data.find(row => row.mine)
      this.setData({ cookNotesRows: data, cookNotesDraft: mine ? mine.text : '', cookNotesMine: !!mine })
    },
    typeCookNote(event) { this.setData({ cookNotesDraft: String(event.detail.value || '').slice(0, 400) }) },
    saveCookNote() {
      const text = this.data.cookNotesDraft.trim()
      if (text) return this.writeCookNote('save', { text })
    },
    removeCookNote() {
      if (!this.data.cookNotesMine || this.data.cookNotesBusy) return
      wx.showModal({
        title: '删掉我的备注？', content: '对方也将看不到你的这条备注；对方写的备注不会变。',
        confirmText: '删除', success: ({ confirm }) => { if (confirm) this.writeCookNote('remove', {}) }
      })
    },
    async writeCookNote(op, fields) {
      const dishId = this.data.cookNotesDishId
      if (!dishId || !this.data.cookNotesOpen || this.data.cookNotesBusy || this.data.cookNotesLoading) return
      const key = this._cookNotesRequest = {}
      this.setData({ cookNotesBusy: true, cookNotesError: '' })
      try {
        const result = await app.coupleAction('cookNotes', { op, dishId, ...fields })
        if (!this.cookNotesCurrent(key)) return
        this.renderCookNoteRows(result.notes)
        wx.showToast({ title: op === 'remove' ? '已删除' : '已共享给搭档', icon: 'none' })
      } catch (err) {
        if (this.cookNotesCurrent(key)) this.setData({ cookNotesError: err.message || '未能保存做菜备注' })
      } finally {
        if (this.cookNotesCurrent(key)) this.setData({ cookNotesBusy: false })
      }
    }
  }
}
