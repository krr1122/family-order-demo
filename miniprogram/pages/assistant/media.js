'use strict'
// 选取、上传、采用结果分开处理。未经确认的内容不进入聊天或配餐。
const app=getApp()
const empty={mediaPath:'',mediaKind:'',mediaStatus:'',mediaError:'',mediaText:'',mediaRemaining:null}
const action=(fn,params)=>new Promise((resolve,reject)=>fn({...params,success:resolve,fail:reject}))
function current(p,token){
  return p._media===token&&token.sid===app._sessionVersion&&p.isCurrentAccount()
}
function begin(p,kind){
  if(!p._visible||!p.isCurrentAccount()||p.data.busy||p.data.mediaStatus)return
  if(!p.data.mediaAvailable){
    p.setData({mediaError:'图片和语音识别还没开通，可以先手动输入。'})
    return
  }
  const token={sid:app._sessionVersion}
  p._media=token
  p.setData({...empty,mediaKind:kind})
  return token
}
function detach(p){
  const r=p._recorder
  if(!r)return
  if(r.offStop)r.offStop(p._stopped)
  if(r.offError)r.offError(p._failed)
  p._recorder=null
}
function reset(p,message=''){
  p._media=null
  const r=p._recorder
  detach(p)
  if(r){try{r.stop()}catch(_){}}
  p.setData({...empty,mediaError:message})
}
async function encoded(path,kind){
  const fs=wx.getFileSystemManager()
  const read=async filePath=>(await action(o=>fs.readFile(o),{filePath,encoding:'base64'})).data
  let data=await read(path)
  if(kind==='image'&&data.length>440000&&wx.compressImage){
    for(const quality of [55,25]){
      const result=await action(o=>wx.compressImage(o),{src:path,quality,compressedWidth:960})
      data=await read(result.tempFilePath)
      if(data.length<=440000)break
    }
  }
  if(!data||data.length>(kind==='image'?440000:200000))throw Error('文件过大或为空，请重新拍摄或录音。')
  return data
}
module.exports={data:{...empty,mediaAvailable:false},methods:{
  takePhoto(){
    const token=begin(this,'image')
    if(!token)return
    this.setData({mediaStatus:'choosing'})
    const fail=e=>{
      if(current(this,token))reset(this,/cancel/i.test(e?.errMsg||'')?'':'暂时打不开相机或相册，请检查权限。')
    }
    try{
      wx.chooseMedia({count:1,mediaType:['image'],sourceType:['camera','album'],sizeType:['compressed'],fail,
        success:res=>{
          if(!current(this,token))return
          const file=res.tempFiles?.[0]
          if(!file?.tempFilePath||file.size>8*1024*1024)return reset(this,'请选择不超过 8 MB 的照片。')
          this.setData({mediaPath:file.tempFilePath,mediaStatus:'preview'})
        }})
    }catch(_){fail()}
  },
  recordVoice(){
    const token=begin(this,'voice')
    if(!token)return
    try{
      const r=this._recorder=wx.getRecorderManager()
      this._failed=()=>{
        if(current(this,token)){
          detach(this)
          reset(this,'录音未成功，请检查麦克风权限或改用文字。')
        }
      }
      this._stopped=res=>{
        if(!current(this,token))return
        detach(this)
        if(!res.tempFilePath||res.duration<500)return reset(this,'说得太短啦，再试一次吧。')
        this.setData({mediaStatus:'preview',mediaPath:res.tempFilePath})
      }
      r.onError(this._failed)
      r.onStop(this._stopped)
      this.setData({mediaStatus:'recording'})
      r.start({duration:15000,sampleRate:16000,numberOfChannels:1,encodeBitRate:48000,format:'mp3'})
    }catch(_){reset(this,'录音暂不可用，请改用文字。')}
  },
  stopVoice(){
    if(this.data.mediaStatus==='recording'&&this._recorder){
      this.setData({mediaStatus:'stopping'})
      try{this._recorder.stop()}catch(_){reset(this,'录音未完成，请重试。')}
    }
  },
  cancelMedia(){reset(this)},
  async recognizeMedia(){
    const token=this._media
    if(!token||!current(this,token)||!this._visible||this.data.mediaStatus!=='preview')return
    const {mediaKind:kind,mediaPath}=this.data
    this.setData({mediaStatus:'loading',mediaError:''})
    try{
      const data=await encoded(mediaPath,kind)
      if(!current(this,token))return
      const result=await app.coupleAction('recognize',{kind,data,consent:true})
      if(!current(this,token))return
      const text=kind==='image'?result.items.join('、'):result.text
      this.setData({mediaStatus:'review',mediaPath:'',mediaText:text,mediaRemaining:result.remaining})
    }catch(err){
      if(current(this,token))reset(this,err.message||'没有识别成功，换个方式试试吧。')
    }finally{
      if(this._media===token&&!current(this,token))reset(this)
    }
  },
  editMedia(e){if(this.data.mediaStatus==='review')this.setData({mediaText:e.detail.value.slice(0,300),mediaError:''})},
  useMedia(){
    if(!this._visible||!this._media||!current(this,this._media)||this.data.busy||this.data.mediaStatus!=='review')return
    const text=this.data.mediaText.trim()
    if(!text)return
    const photo=this.data.mediaKind==='image'
    const previous=photo?this.data.tableForm.have:this.data.draft
    const value=[previous,text].filter(Boolean).join(photo?'、':' ')
    if(value.length>300)return this.setData({mediaError:'合并后超过 300 字，请先精简一下。'})
    if(photo){
      this.editTable({currentTarget:{dataset:{key:'have'}},detail:{value}})
      this.setData({tableOpen:true},()=>this.scrollToKitchen('#table-start'))
    }else this.updateDraft(value)
    reset(this)
  }
}}
