import { hashPassword } from './security.mjs'

if (process.stdin.isTTY) {
  console.error('请通过标准输入传入密码，勿写入命令行参数。')
  process.exit(1)
}
process.stdin.setEncoding('utf8')
let password = ''
for await (const chunk of process.stdin) password += chunk
password = password.replace(/\r?\n$/, '')
if (password.length < 14 || password.length > 256) {
  console.error('密码需要 14–256 个字符。')
  process.exit(1)
}
console.log(await hashPassword(password))
