'use strict'
const app=getApp()
const units=['克','千克','斤','两','个','根','只','颗','枚','块','条','份','棵','把','瓣','片','盒','瓶','袋','包','罐','勺','杯','碗','张','段','朵','支','头','毫升','升','粒']
const blank={fridgeName:'',fridgeAmount:'',fridgeUnit:0,fridgeExpires:'',fridgeEditing:false,fridgeConfirm:''}
const data={...blank,fridgeOpen:false,fridgeUse:false,fridgeItems:[],fridgeUnits:units,fridgeRev:null,fridgeDay:'',fridgeNote:'',fridgeError:'',fridgeSummary:''}
function snapshot(res){
  if(!res||!Array.isArray(res.items)||!Number.isInteger(res.revision)||!res.date)throw Error('请检查网络和新版云函数。')
  const soon=res.items.filter(r=>r.soon).length
  const expired=res.items.filter(r=>r.expired).length
  return {fridgeDay:res.date,fridgeRev:res.revision,fridgeItems:res.items,
    fridgeSummary:res.items.length+' 项 · '+soon+' 项临期 · '+expired+' 项已过期'}
}
function ready(page){
  return page._visible && page.data.paired && page.isCurrentAccount() && !page.data.busy
}
async function sync(page,op,payload={}){
  if(!ready(page))return
  const request=page.begin('fridge')
  if(!request)return
  const d=page.data
  page.setData({fridgeOpen:true,fridgeError:'',fridgeNote:'',fridgeConfirm:''})
  try{
    const res=await app.coupleAction('fridge',{op,date:d.fridgeDay,revision:d.fridgeRev,...payload})
    if(!page.current(request))return
    const next=snapshot(res)
    if(d.fridgeUse && (d.fridgeRev!==res.revision||d.fridgeDay!==res.date)){
      page.resetWeek()
      page.discardProposal()
      Object.assign(next,{tableResult:null,tableDate:'',tableStatus:'冰箱已变动，请重新配餐。'})
    }
    page.setData({...next,...blank,fridgeNote:op==='get'?'':op==='remove'?'已从双人冰箱移除。':'已保存到双人冰箱。'})
  }catch(err){
    if(page.current(request)){
      const refresh=err.code==='STALE_FRIDGE'||!err.code||op==='get'
      page.setData({fridgeError:err.message||'保存状态未知，请刷新后核对。',...(refresh?{fridgeRev:null,fridgeItems:[],fridgeSummary:''}:{})})
    }
  }finally{page.finish(request)}
}
const methods={
  toggleFridge(){
    if(!ready(this))return
    if(this.data.fridgeOpen)this.setData({fridgeOpen:false,...blank})
    else return sync(this,'get')
  },
  refreshFridge(){return sync(this,'get')},
  fridgeField(e){
    if(!ready(this))return
    const key=e.currentTarget.dataset.field
    if(!['fridgeName','fridgeAmount','fridgeUnit','fridgeExpires'].includes(key))return
    if(key==='fridgeName'&&this.data.fridgeEditing)return
    this.setData({[key]:key==='fridgeUnit'?Number(e.detail.value):e.detail.value,fridgeConfirm:'',fridgeNote:'',fridgeError:''})
  },
  clearExpiry(){if(ready(this))this.setData({fridgeExpires:''})},
  cancelFridge(){if(ready(this))this.setData({...blank,fridgeNote:'',fridgeError:''})},
  editFridge(e){
    const row=this.data.fridgeItems[e.currentTarget.dataset.index]
    if(!ready(this)||!row)return
    this.setData({fridgeEditing:true,fridgeName:row.name,fridgeAmount:String(row.amount),fridgeUnit:units.indexOf(row.unit),fridgeExpires:row.expires,fridgeError:'',fridgeConfirm:'',fridgeNote:''})
    if(wx.pageScrollTo)wx.pageScrollTo({selector:'#fridge-editor',offsetTop:-110})
  },
  saveFridge(){
    if(!ready(this)||this.data.fridgeRev===null)return
    const d=this.data
    if(!d.fridgeName.trim()||!/^\d+(?:\.\d{1,3})?$/.test(d.fridgeAmount)||Number(d.fridgeAmount)<=0){
      this.setData({fridgeError:'请填食材名和大于零的余量，最多三位小数。',fridgeNote:''})
      return
    }
    return sync(this,d.fridgeEditing?'edit':'add',{name:d.fridgeName.trim(),amount:Number(d.fridgeAmount),unit:units[d.fridgeUnit],expires:d.fridgeExpires})
  },
  removeFridge(e){
    const row=this.data.fridgeItems[e.currentTarget.dataset.index]
    if(!ready(this)||!row||this.data.fridgeRev===null)return
    if(this.data.fridgeConfirm!==row.name){
      this.setData({...blank,fridgeConfirm:row.name,fridgeError:'',fridgeNote:''})
      return
    }
    return sync(this,'remove',{name:row.name})
  },
  useFridge(e){
    if(!ready(this))return
    this.resetWeek()
    this.discardProposal()
    this.setData({fridgeUse:!!e.detail.value,tableResult:null,tableDate:'',tableError:'',tableStatus:'',
      tableForm:{...this.data.tableForm,skip:[],lock:'',selection:'',round:0}})
  }
}
module.exports={data,methods,snapshot}
