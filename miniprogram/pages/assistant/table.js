'use strict'
const app = getApp()
module.exports = function createTableUi(engine, photos, fridge) {
  const initial = () => ({ a:'', b:'', have:'', avoid:'', time:40, count:2, fresh:false, only:false, skip:[], lock:'', round:0 })
  const data = {
    ...fridge.data,
    tableOpen:false, tableNeedsClarify:false, localTable:false, tableForm:initial(), tableResult:null, tableError:'',
    tableStatus:'', tableDate:'', tableInput:'', tableTimes:[20,30,40,60,0], tableCounts:[1,2]
  }
  const attrs = e => e.currentTarget.dataset
  const combine = (first, second) => engine.split([...engine.split(first),...engine.split(second)]).join('、')
  const resetChoice = form => ({ ...form, lock:'', selection:'', skip:[], round:0 })
  function route(text, active) {
    if (/过敏|乳糜泻|不耐受|严重忌口/.test(text))return true
    if (/联网|明天|明晚|后天|昨天|记住|忘记|谁做|订单|取消我|帮我点|新增|如何做|怎么做|收藏的|查一下/.test(text)) return false
    if ((active || /想吃|配餐|配菜/.test(text)) && /吃不了|吃不得|不能吃|不吃|别放|不放|忌口|避开/.test(text))return true
    if (/配一桌|帮.{0,4}配餐|开饭搭子|一起配菜|只用家里|一二想吃.*布布|布布想吃.*一二|冰箱有|冰箱里有|不想出门买菜|家里有.+(?:分钟|想吃)|(?:分钟|半小时).*(?:做完|吃上|做好)/.test(text)) return true
    return active && /^(?:[一二布我对方]*想吃|家里|还有|换第|保留第|换一组|换一桌|取消保留|不吃|不辣|只做|做[一两二]|不买菜|不重样|最近吃过|可以重复|时间不限|半小时|[0-9]+分钟|就这桌|就这两道|加入草稿|下单|整理采购|缺什么|过敏)/.test(text)
  }
  function here(page) {
    return page._visible && (page.data.localTable ? app.globalData.cloudConfigured === false : page.isCurrentAccount())
  }
  function clearPreview(page) {
    page.resetWeek()
    page.discardProposal()
    page._pendingOrderPreview=false
    page._cancelContext=null
  }
  const methods = {
    ...fridge.methods,
    clearTableAfterSignout(){
      this.resetWeek()
      this.setData({...data,tableOpen:true,tableError:'绑定或登录状态已变化，请重新进入厨房。'})
    },
    toggleTable() {
      if (!here(this) || this.data.busy) return
      if (this.data.tableOpen) {
        clearPreview(this)
        this.setData({...data,localTable:this.data.localTable})
      } else this.setData({tableOpen:true})
    },
    clearTable(){
      if(!here(this)||this.data.busy)return
      clearPreview(this)
      this.setData({...data, tableOpen:true,localTable:this.data.localTable})
    },
    editTable(event) {
      if (!here(this)||this.data.busy) return
      const {key,value} = attrs(event)
      if(!['a','b','avoid','have','only','fresh','time','count'].includes(key)) return
      const val=value===undefined?event.detail.value:Number(value)
      const form=resetChoice({...this.data.tableForm,[key]:val})
      clearPreview(this)
      this.setData({tableNeedsClarify:key==='avoid' && val.trim()?false:this.data.tableNeedsClarify,tableForm:form,tableResult:null,tableError:'',tableDate:''})
    },
    typeTable(event){this.setData({tableInput:event.detail.value})},
    submitTable(){return this.tableTalk(this.data.tableInput.trim())},
    tableButton(event){return this.tableTalk(attrs(event).text)},
    async tableTalk(text, fields) {
      if (!here(this)||this.data.busy||(!text&&!fields)) return
      if(/^(?:帮我(?:们)?)?(?:安排|规划|排|生成)(?:一周|七天|7天)(?:菜单|食谱)?$/.test(text)&&this.data.paired){
        this.setData({tableInput:'',draft:''})
        return this.generateWeek()
      }
      this.setData({tableOpen:true,tableInput:'',draft:'',error:''})
      this._smartTurns=[]
      this._kitchenContext=null
      this._mealContext=null
      this._lastLookupAt=Date.now()
      if (!this.data.localTable && text && !fields) this.pushMessages(['user',text])
      clearPreview(this)
      if (/过敏|乳糜泻|不耐受|严重忌口/.test(text)) {
        this.setData({tableResult:null,tableForm:{...this.data.tableForm,avoid:combine(this.data.tableForm.avoid,'过敏')},tableError:'涉及过敏，请先核对完整配料和交叉接触风险，已暂停配餐。'})
        return this.scrollTable()
      }
      if (/^(?:就这桌|就这两道|加入草稿|下单)[，,吧。！\s]*(?:帮我下单|下单|加入草稿)?[吧。！]*$/.test(text)) return this.previewTable()
      if (/^(整理采购|缺什么)[？?。]*$/.test(text)) return this.shopTable()
      if(/明天|后天|明晚|下周/.test(text)){
        this.setData({tableError:'配餐卡用于今天。其他日期请在厨房对话里说明日期、餐次和菜名。',tableResult:null})
        return this.scrollTable()
      }
      let form=this.data.tableForm
      if (fields) {
        const n=resetChoice({...form,...fields})
        n.avoid=combine(form.avoid,fields.avoid)
        n.have=engine.extendStock(form.have,fields.have)
        form=n
      }
      const me=app.getAccount && app.getAccount()
      const update=engine.turn(form,this.data.tableResult,text,me && (me.displayName==='布布'||(me.displayName!=='一二' && me.avatarChoice==='bubu'))?'b':'a')
      if (update.next) {
        form=update.next
        if(fields){
          // 语义字段优先于未切分的长句，保留规则识别出的限制。
          if(fields.a)form.a=fields.a
          if(fields.b)form.b=fields.b
        }
      }
      else if (update.blocked || (!fields && !/开饭搭子|配一桌|配餐|一起配菜/.test(text))) {
        this.setData({tableNeedsClarify:!!update.blocked||this.data.tableNeedsClarify,tableError:update.error,tableResult:null,tableDate:''})
        return this.scrollTable()
      }
      const mealType=/今晚|晚饭|晚餐/.test(text)?'dinner':/中午|午餐|午饭/.test(text)?'breakfast':this.data.mealType
      this.setData({tableForm:form,mealType,tableNeedsClarify:this.data.tableNeedsClarify && form.avoid===this.data.tableForm.avoid})
      return this.planTable()
    },
    scrollTable() {
      if(!this.data.localTable)this.scrollToKitchen(this.data.tableResult?'#table-result':'#table-start')
      else if(wx.pageScrollTo)wx.pageScrollTo({selector:this.data.tableResult?'#table-result':'#table-start',offsetTop:-95})
    },
    async planTable(){
      if(!here(this)||this.data.busy)return
      clearPreview(this)
      if(this.data.tableNeedsClarify){
        this.setData({tableError:'请先填写「共同避开」的具体食材，或重填这桌的条件。'})
        return this.scrollTable()
      }
      const form={...this.data.tableForm}
      const local=this.data.localTable
      const request=local?null:this.begin('table')
      if(!local&&!request)return
      this.setData({tableOpen:true,tableError:'',tableStatus:'',tableResult:null,tableDate:''})
      try{
        let items,date='',status='本机菜单 · 无共享记录'
        if(!local){
          try {
            const res=await app.coupleAction('sharedMenu',{op:'planner'})
            if(!this.current(request)||!here(this))return
            if (!Array.isArray(res.items)||!res.date) throw Error('planner unavailable')
            items=res.items
            date=res.date
            status=res.hasHistory?'共享菜单 · 已参考收藏、评价和近 7 天点单':'共享菜单 · 还没有近期记录'
          } catch (err){
            if(!this.current(request)||!here(this))return
            if (err && ['NOT_PAIRED','SESSION_CHANGED','FORBIDDEN','UNAUTHORIZED'].includes(err.code)) {
              this.clearTableAfterSignout()
              return
            }
            status='暂时读不到云端，仅按本机缓存配餐。恢复连接后请重新配餐。'
          }
        }
        if(!items)items=(app.getStorageSync&&app.getStorageSync('dishes'))||[]
        if (!Array.isArray(items)) items=[]
        if(!date && form.fresh) throw Error('无法核对近 7 天的订单，请联网重试，或关闭「近 7 天不重复」。')
        let inventory=null
        if(!local && this.data.fridgeUse){
          if(!date)throw Error('无法核对冰箱余量，请联网重试，或关闭冰箱配餐后手填。')
          inventory=await app.coupleAction('fridge',{op:'get'})
          if(!this.current(request)||!here(this))return
          if(inventory.date!==date)throw Error('已跨日，请重新配餐。')
          // 编辑中的余量属于打开编辑框时的版本，不悄悄更新编辑依据。
          if(!this.data.fridgeEditing&&!this.data.fridgeConfirm&&!this.data.fridgeName&&!this.data.fridgeAmount)
            this.setData({...fridge.snapshot(inventory),fridgeError:'',fridgeNote:''})
          status+=' · 冰箱可用 '+inventory.items.filter(x=>!x.expired).length+' 项，已排除过期记录'
        }
        const result=engine.plan(items,inventory?engine.withFridge(form,inventory.items):form)
        if(inventory)result.fridge={fridgeRevision:inventory.revision,fridgeDate:inventory.date}
        if(result.error){
          this.setData({tableStatus:status, tableError:result.error})
          return
        }
        result.dishes.forEach(d=>{ d.photo=photos[d.name]||'' })
        result.haveLabel=result.have.join('、')||'未匹配到'

        this.setData({tableStatus:status,tableDate:date,tableResult:result})
        if(!local){
          this.pushMessages(['assistant', result.dishes.map(x=>x.name).join(' ＋ ')+(result.minutes?'，约 '+result.minutes+' 分钟。':'，用时待核对。')+
            (result.missed?'这次没配上「'+result.missed+'」。':'')+'可以换一道，或在配餐卡里预览点单。'])
        }
      }catch(err){if(here(this))this.setData({tableError:err.message||'请重新配餐。'})}
      finally{
        if(request)this.finish(request)
        if(here(this))this.scrollTable()
      }
    },
    async loadPantry(){
      if(!here(this)||this.data.localTable)return
      if(this.data.busy)return
      clearPreview(this)
      const r=this.begin('pantry')
      if(!r)return
      try{
        const res=await app.coupleAction('menuShopping',{op:'get'})
        if(!this.current(r)||!here(this))return
        const have=engine.extendStock(this.data.tableForm.have,res.atHome)
        this.setData({tableForm:resetChoice({...this.data.tableForm,have}),tableResult:null,tableError:'',
          tableStatus:res.atHome&&res.atHome.length?'已合并今天标记为家里有的食材，请核对。':'今天还没有标记家里已有的食材。'})
      }catch(e){if(this.current(r))this.setData({tableError:'暂时读不到共享食材，可手动填写。'})}
      finally{this.finish(r)}
    },
    copyTable(){
      if(here(this)&&this.data.tableResult)wx.setClipboardData({data:engine.copyText(this.data.tableResult)})
    },
    readyTable(){
      if(!here(this)||this.data.busy)return false
      if(!this.data.tableDate||!this.data.tableResult){
        this.setData({tableError:'请先在已绑定的厨房里联网配好一桌，再预览操作。'})
        this.scrollTable()
        return false
      }
      return true
    },
    async shopTable(){
      if(!this.readyTable())return
      const table=this.data.tableResult
      clearPreview(this)
      this.setData({toolsOpen:true})
      await this.openIngredientsForDishes(table.dishes.map(d=>d.id),{origin:'table',mealType:this.data.mealType,...(table.fridge||{})})
      if(!here(this)||table!==this.data.tableResult||!this.data.ingredientsPreviewed)return
      if(this.data.ingredientsDate!==this.data.tableDate){this.closeIngredients();this.setData({tableError:'日期已变化，请重新配餐。'});return}
      const rows=this.data.ingredientRows.map(row=>{
        const gap=table.short.find(g=>g.name===row.name)
        const uncertain=table.verify.includes(row.name)
        const hint=gap?'还差 '+gap.amount+gap.unit:uncertain?'请核对用量':''
        const detail=[row.detail,hint].filter(Boolean).join(' · ')
        const have=!gap && !(uncertain&&table.buy.includes(row.name)) && ((row.have&&!table.fridge)||table.have.includes(engine.food.key(row.name)))
        return {...row,detail,have}
      })
      this.setData({ingredientRows:rows,ingredientWanted:rows.filter(x=>!x.have).length})
    }
  }
  return {data,methods,route}
}
