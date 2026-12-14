'use strict'
const app=getApp()
const initial={active:null,pending:null,preview:null,hasMenu:false,revision:null,busy:'',notice:'',error:'',filter:false,selected:0,blocked:false}
function card(raw){
  if(!raw)return null
  const rows=raw.rows.map(r=>({...r,amountText:r.amount===null?'需核量':r.amount+r.unit,
    dateText:r.first.slice(5).replace('-','/'),selected:!r.previous}))
  const done=rows.filter(r=>r.picked).length
  return {...raw,rows,done,remaining:rows.length-done,percent:Math.round(100*done/Math.max(rows.length,1)),
    period:raw.start.slice(5).replace('-','/')+' — '+raw.end.slice(5).replace('-','/')}
}
const idx=e=>Number(e.currentTarget.dataset.index)
Page({
  data:{...initial},
  onShow(){
    this._visible=true
    this._sid=app._sessionVersion
    this.setData({...initial})
    if(!app.canEnterKitchen()||!app.globalData.cloudReady){
      this.setData({error:'请先登录并绑定双人厨房。'});return
    }
    return this.refresh()
  },
  onHide(){this._visible=false;this._request=null},
  onUnload(){this.onHide()},
  async onPullDownRefresh(){try{await this.refresh()}finally{wx.stopPullDownRefresh()}},
  valid(){
    if(this._sid!==app._sessionVersion||!app.globalData.cloudReady){
      this.setData({...initial,error:'厨房账号已变化，请重新进入。'});return false
    }
    return this._visible&&!this.data.busy
  },
  async request(op,fields={},notice=''){
    if(!this.valid())return
    if(this.data.blocked&&op!=='get')return
    const key=this._request={}
    this.setData({busy:op,error:'',notice:''})
    try{
      const result=await app.coupleAction('weekBuy',{op,revision:this.data.revision,...fields})
      if(!this._visible||key!==this._request||this._sid!==app._sessionVersion)return
      const preview=card(result.preview)
      this.setData({revision:result.revision,active:card(result.active),pending:card(result.pending),hasMenu:result.hasMenu,
        preview,selected:preview?preview.rows.filter(x=>x.selected).length:0,notice,blocked:false,
        filter:op==='pick'&&this.data.filter})
    }catch(err){
      if(this._visible&&this._request===key)this.setData({blocked:true,error:(err.message||'操作结果暂时未知。')+' 请刷新核对。'})
    }finally{
      if(this._request===key&&this._visible){
        this._request=null
        if(this._sid!==app._sessionVersion)this.setData({...initial,error:'厨房账号已变化，请重新进入。'})
        else this.setData({busy:''})
      }
    }
  },
  refresh(){return this.request('get')},
  calculate(){return this.request('preview')},
  closePreview(){if(this.valid())this.setData({preview:null,selected:0})},
  choose(e){
    if(!this.valid()||!this.data.preview||this.data.blocked)return
    const preview=this.data.preview
    const rows=preview.rows.map((r,i)=>i===idx(e)?{...r,selected:!r.selected}:r)
    this.setData({preview:{...preview,rows},selected:rows.filter(r=>r.selected).length})
  },
  submit(){
    const p=this.data.preview
    if(!p||!this.data.selected)return
    return this.request('submit',{digest:p.digest,ids:p.rows.filter(x=>x.selected).map(x=>x.id)},'已交给搭档核对，可在本页刷新查看进度。')
  },
  accept(){
    const p=this.data.pending
    if(!p||p.mine||p.outdated)return
    return this.request('approve',{},'两人已核对，可以开始采购。')
  },
  sendBack(){
    if(this.data.pending)return this.request('return',{},'已取消这份提议，原清单保持不变。')
  },
  checkRow(e){
    const row=this.data.active?.rows[idx(e)]
    if(!row||this.data.preview)return
    return this.request('pick',{id:row.id,picked:!row.picked})
  },
  filterRows(){if(this.valid())this.setData({filter:!this.data.filter})},
  copyRows(){
    if(!this.valid()||!this.data.active||this.data.blocked)return
    const a=this.data.active
    const lines=a.rows.filter(x=>!x.picked).map(x=>x.name+' '+x.amountText+' · '+x.dateText+' 首次需要')
    wx.setClipboardData({data:['一二布布厨房 · '+a.period+' 待买',...lines].join('\n')})
  }
})
