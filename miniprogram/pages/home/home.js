const app = getApp()
const together = require('../../utils/together')
const todayKey = () => new Date(Date.now()+28800000).toISOString().slice(0,10)
const key = e => e.currentTarget.dataset.key
const empty = {cookKnown:false,board:null,assignment:null,mealCard:null,missing:[],unknown:[],dateLabel:'',
  myWish:null,peerWish:null,myNote:null,peerNote:null,weekText:'',fridgeText:'',editingNote:false,
  dayError:'',dayBusy:false,cookBusy:false,sending:false}
Page({
  data: {
    ...empty,cloudConfigured:false, account:null,statusText:'本机体验',accountTop:24,
    wishes:together.wishes,notes:together.notes,replies:together.replies,
    meals:[{key:'breakfast',label:'午餐'},{key:'dinner',label:'晚餐'}],meal:'dinner'
  },
  onLoad(){
    const info=wx.getWindowInfo?wx.getWindowInfo():wx.getSystemInfoSync()
    const top=Math.max(info.statusBarHeight||20,info.safeArea?.top||0)
    const capsule=wx.getMenuButtonBoundingClientRect&&wx.getMenuButtonBoundingClientRect()
    this.setData({accountTop:Math.max(top,capsule?.top||top+4),meal:new Date(Date.now()+28800000).getUTCHours()<13?'breakfast':'dinner'})
  },
  async onShow(){
    this._visible=true
    const run=this._run={}
    clearTimeout(this._timer)
    const configured=!!app.globalData.cloudConfigured
    let account=configured?app.getAccount():null
    this._session=app._sessionVersion
    this.setData({...empty,cloudConfigured:configured,account,statusText:configured?'登录并绑定厨房':'本机体验'})
    if(configured&&app.globalData.privacyAgreed&&wx.getStorageSync('coupleSignedInV2')){
      try{account=(await app.coupleAction('status')).account}
      catch(_){if(this._run===run&&!account)this.setData({statusText:'重新登录'} )}
    }
    if(this._run!==run)return
    this.setData({account,statusText:account?'邀请搭档':this.data.statusText})
    if(!account?.paired)return
    this._session=app._sessionVersion
    await this.refreshDay()
    const poll=async()=>{
      if(this._run!==run||!this.current())return
      if(!this.data.dayBusy&&!this.data.sending&&!this.data.cookBusy){
        if(this.data.board?.today.date!==todayKey())await this.refreshDay()
        else await this.pullPair()
      }
      if(this._run===run)this._timer=setTimeout(poll,30000)
    }
    if(this._run===run)this._timer=setTimeout(poll,30000)
  },
  onHide(){this._run=null;this._visible=false;this._read=null;clearTimeout(this._timer)},
  onUnload(){this.onHide()},
  async onPullDownRefresh(){try{await this.refreshDay()}finally{wx.stopPullDownRefresh()}},
  current(){
    if(!this._visible)return false
    const user=app.getAccount()
    if(user?.paired&&this._session===app._sessionVersion&&user.openId===this.data.account?.openId&&user.pairId===this.data.account?.pairId)return true
    this.setData({...empty,account:null,statusText:'请重新进入厨房'})
    return false
  },
  async refreshDay(){
    if(!this.current()||this.data.sending||this.data.cookBusy)return
    const run=this._run,req=this._read={}
    if(this.data.board&&this.data.board.today.date!==todayKey())this.setData({...empty})
    this.setData({dayBusy:true,dayError:''})
    try{
      const [board,cook]=await Promise.all([app.coupleAction('kitchenDay',{}),app.coupleAction('dailyCook',{op:'get',date:todayKey()})])
      if(run!==this._run||req!==this._read||!this.current())return
      if(board.today.date!==cook.date)throw Error('已跨日，请刷新饭桌。')
      this.setData({...together.present(board,this.data.meal),cookKnown:true,assignment:cook.assignment})
    }catch(err){
      if(run===this._run&&req===this._read&&this.current())this.setData({dayError:err.message||'请刷新饭桌'})
    }finally{if(run===this._run&&req===this._read)this.setData({dayBusy:false})}
  },
  async pullPair(){
    const run=this._run,req=this._read={}
    try{
      const [pair,cook]=await Promise.all([app.coupleAction('together',{op:'get'}),app.coupleAction('dailyCook',{op:'get',date:todayKey()})])
      if(run!==this._run||req!==this._read||!this.current())return
      if(pair.date!==this.data.board.today.date)return this.refreshDay()
      this.setData({...together.present({...this.data.board,pair},this.data.meal),assignment:cook.assignment})
    }catch(_){if(run===this._run&&req===this._read&&this.current())this.setData({dayError:'同步中断，请下拉刷新。'})}
  },
  canChange(){
    if(!this.current()||!this.data.board||this.data.dayBusy||this.data.sending||this.data.cookBusy||this.data.dayError)return false
    if(this.data.board.today.date!==todayKey()){this.refreshDay();return false}
    return true
  },
  chooseMeal(e){
    const meal=key(e)
    if(this.canChange()&&this.data.meals.some(m=>m.key===meal))this.setData({meal,...together.present(this.data.board,meal)})
  },
  async change(action,fields){
    if(!this.canChange())return
    const run=this._run,board=this.data.board
    this._read=null
    this.setData({sending:true,cookBusy:action==='dailyCook'})
    try{
      const result=await app.coupleAction(action,{...fields,date:board.today.date})
      if(this._run!==run||!this.current())return
      if(result.date!==board.today.date)throw Error('今天的安排已变，请刷新。')
      if(action==='dailyCook')this.setData({assignment:result.assignment})
      else this.setData({...together.present({...board,pair:result},this.data.meal),editingNote:false})
    }catch(err){
      if(run===this._run&&this.current())this.setData({dayError:(err.message||'同步失败')+' 请刷新核对。'})
    }finally{if(run===this._run)this.setData({sending:false,cookBusy:false})}
  },
  selectCook(e){return this.change('dailyCook',{op:'set',memberId:e.currentTarget.dataset.member})},
  shareWish(e){
    if(!this.canChange())return
    const {meal,board}=this.data
    const mine=board.pair.me[meal]
    return this.change('together',{op:'wish',meal,wish:mine.value===key(e)?'':key(e),revision:mine.revision})
  },
  toggleNotes(){this.setData({editingNote:!this.data.editingNote})},
  sendNote(e){
    if(this.canChange())return this.change('together',{op:'note',value:key(e),revision:this.data.board.pair.me.note.revision})
  },
  replyNote(e){
    if(this.canChange())return this.change('together',{op:'reply',value:key(e),revision:this.data.board.pair.peer.note.revision})
  },
  nextStep(){if(this.canChange())this.route(this.data.mealCard.action)},
  openTool(e){this.route(key(e))},
  route(action){
    if(action==='fridge'&&!this.data.account?.paired){
      if(!this.data.cloudConfigured)return wx.showToast({title:'双人冰箱需要连接云端厨房',icon:'none'})
      return this.openCouple()
    }
    if(!this.current())return
    const meal=this.data.meal
    if(action==='order'){
      app.globalData.kitchenOrderTarget={date:todayKey(),mealType:meal,version:app._sessionVersion}
      return wx.switchTab({url:'/pages/order/order',fail:()=>{app.globalData.kitchenOrderTarget=null}})
    }
    const links={week:'/pages/week-buy/week-buy',cook:'/pages/cooking/cooking',shop:'/pages/cooking/cooking?section=shopping'}
    if(Object.hasOwnProperty.call(links,action))return wx.navigateTo({url:links[action]})
    if(['table','plan','fridge','weekly','chat','media'].includes(action))wx.navigateTo({url:'/pages/assistant/assistant?from='+action+'&meal='+meal})
  },

  ensurePrivacy(next) {
    if (app.globalData.privacyAgreed) { next(); return }
    wx.showModal({
      title: '隐私保护提示',
      content: '登录时会使用微信小程序身份标识。绑定后，双方可查看当餐口味、今日小纸条与回应、共享菜单、订单、做饭安排和厨房操作记录。在情侣空间发布的菜品评价、心情与爱心也对双方可见。菜品图片存于云存储，发布内容可能通过微信官方 API 检测。不绑定时不会共享厨房数据。问布布的拍照和录音功能可选，点同意识别后才会将本次文件经云函数发送至阿里云百炼识别。',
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
      else {
        const target={date:todayKey(),meal:this.data.meal,session:app._sessionVersion}
        app.globalData.menuMeal=target
        wx.switchTab({url:'/pages/index/index',fail:()=>{
          if(app.globalData.menuMeal===target)app.globalData.menuMeal=null
        }})
      }
    })
  }
})
