const app = getApp()
const data = { menuSearch: [], menuRecommendations: [], showMenuRecommendations: false, assistantDishDraft: null, kitchenSources: [], showKitchenSources: false }

const methods = {
  showKitchenResult(result) {
    const dish = result.dishDraft
    const menuSearch = Array.isArray(result.menuSearch) ? result.menuSearch : []
    const menuRecommendations = Array.isArray(result.menuRecommendations) ? result.menuRecommendations : []
    const kitchenSources = Array.isArray(result.kitchenSources) ? result.kitchenSources : []
    this.setData({
      menuSearch, menuRecommendations, showMenuRecommendations: menuRecommendations.length > 0,
      assistantDishDraft: dish && typeof dish.name === 'string' && Array.isArray(dish.ingredients) ? dish : null,
      kitchenSources, showKitchenSources: kitchenSources.length > 0
    }, () => {
      if (this._visible && (dish || menuSearch.length || menuRecommendations.length || kitchenSources.length) &&
          typeof wx.pageScrollTo === 'function') wx.pageScrollTo({ selector: '#assistant-web-result', duration: 180 })
    })
  },

  openDishDraft() {
    const account = app.getAccount()
    const dish = this.data.assistantDishDraft
    if (!dish || this._openingDishDraft || !this._visible || this.data.busy || !account ||
        !account.paired || [account.pairId, account.memberId, account.openId].join('|') !== this._scope) return
    const scope = this._scope
    const version = app._sessionVersion
    const handoff = {
      dish, pairId: account.pairId, openId: account.openId, version,
      onSaved: (id) => {
        const current = app.getAccount()
        if (this._scope !== scope || app._sessionVersion !== version || !current || !current.paired ||
            [current.pairId, current.memberId, current.openId].join('|') !== scope) return
        this.rememberKitchenContext({ kind: 'addedDish', dishIds: [id] })
      }
    }
    app.globalData.assistantDishDraft = handoff
    this._openingDishDraft = true
    wx.navigateTo({
      url: '/pages/dish-edit/dish-edit?source=assistant',
      success: () => {
        this._openingDishDraft = false
        if (this.data.assistantDishDraft === dish) this.setData({ assistantDishDraft: null })
      },
      fail: () => {
        this._openingDishDraft = false
        if (app.globalData.assistantDishDraft === handoff) app.globalData.assistantDishDraft = null
        this.setData({ error: '打不开菜品编辑页，请重新试一下。' })
      }
    })
  },

  copyKitchenSource(event) {
    const source = this.data.kitchenSources[Number(event.currentTarget.dataset.index)]
    if (source && /^https?:\/\//i.test(source.url)) wx.setClipboardData({ data: source.url })
  },

  goRecommendedMenu() { wx.switchTab({ url: '/pages/index/index' }) }
}

module.exports = { data, methods }
