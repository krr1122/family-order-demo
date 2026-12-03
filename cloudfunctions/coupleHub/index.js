const cloud = require('wx-server-sdk')
const { createService } = require('./service')
const { createDeepSeek, createDeepSeekKitchen } = require('./deepseek')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const serve = createService(cloud.database({ throwOnNotFound: false }), {
  getTempFileURL: (fileList) => cloud.getTempFileURL({ fileList }),
  phoneEnv: process.env,
  assistantEnv: process.env,
  assistantModel: createDeepSeek(process.env),
  assistantKitchen: createDeepSeekKitchen(process.env),
  requestPhone: (code) => cloud.openapi.phonenumber.getPhoneNumber({ code }),
  storageEnv: process.env.BUBU_STORAGE_ENV || process.env.TCB_ENV || process.env.SCF_NAMESPACE
})

exports.main = (event) => {
  const { OPENID, APPID } = cloud.getWXContext()
  return serve(event, OPENID, { appId: APPID })
}
