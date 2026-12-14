process.env.TZ='Asia/Shanghai'
// 独立的客户端模块、缓存与会话。页面和 coupleHub 运行项目源码，微信 API 与数据库本地模拟。
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const assert=require('node:assert/strict')
const {simulatedDb}=require('./simulated-db.cjs')
const {createService}=require('../cloudfunctions/coupleHub/service')
const root=path.resolve(__dirname,'../miniprogram')
const copy=obj=>JSON.parse(JSON.stringify(obj))
const day=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10)
function phone(id,service){
 const storage=new Map([['privacyAgreed',true]]),cache=new Map()
 let app,view
 const wx={
  getStorageSync:k=>structuredClone(storage.get(k)),setStorageSync:(k,v)=>storage.set(k,structuredClone(v)),removeStorageSync:k=>storage.delete(k),
  getWindowInfo:()=>({windowWidth:375,statusBarHeight:22}),showToast(){},reLaunch(){},pageScrollTo(){},stopPullDownRefresh(){},
  cloud:{init(){},async callFunction({name,data}){
    assert.equal(name,'coupleHub')
    return {result:copy(await service(copy(data),id))}
  }}
 }
 const ctx=vm.createContext({wx,getApp:()=>app,App:x=>app=x,Page:p=>view=p,console,setTimeout,clearTimeout,setInterval,clearInterval,Date})
 function run(file,main=false){
  if(!main&&cache.has(file))return cache.get(file).exports
  const mod={exports:{}}
  if(!main)cache.set(file,mod)
  const load=rel=>run(require.resolve(path.resolve(path.dirname(file),rel)))
  let source=fs.readFileSync(file,'utf8')
  // 仅在测试虚拟机中启用模拟云环境，公开版无需配置真实云环境也能验证双人流程。
  if(file===path.join(root,'app.js'))source=source.replace(/const CLOUD_ENV_ID = '.*'/,"const CLOUD_ENV_ID = 'simulated-kitchen-test'")
  vm.runInContext('(function(module,exports,require){\n'+source+'\n})',ctx,{filename:file})(mod,mod.exports,load)
  return mod.exports
 }
 run(path.join(root,'app.js'))
 app.onLaunch()
 return {app,wx,page(name,options={}){
   run(path.join(root,'pages',name,name+'.js'),true)
   const p=view
   p.setData=function(delta,done){Object.assign(this.data,delta);if(done)done.call(this)}
   if(p.onLoad)p.onLoad(options)
   return p
 }}
}
async function kitchen(){
 const db=simulatedDb()
 const service=createService(db,{assistantEnv:{BUBU_ASSISTANT_HMAC_KEY:'local-example-'.repeat(4)}})
 const a=phone('cook',service),b=phone('guest',service),other=phone('other',service)
 await a.app.coupleAction('profile',{displayName:'布布'})
 await b.app.coupleAction('profile',{displayName:'一二'})
 const {code}=await a.app.coupleAction('invite')
 await b.app.coupleAction('join',{code})
 await a.app.coupleAction('status')
 await Promise.all([a.app.globalData.cloudSyncPromise,b.app.globalData.cloudSyncPromise])
 assert.equal(a.app.getStorageSync('dishes').length,22)
 const open=async handset=>{const page=handset.page('assistant');await page.onShow();await page.onReady();return page}
 return {a,b,other,open,service,db}
}
const event=(dataset={},value)=>({currentTarget:{dataset},detail:{value}})
module.exports={kitchen,phone,day,event,copy}
