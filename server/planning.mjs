export const planningTimeZone = 'Asia/Hong_Kong'

const calendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: planningTimeZone, year: 'numeric', month: '2-digit', day: '2-digit'
})
export const localDay = (time = Date.now()) => calendar.format(time)

const deadlineDate = /(?:截止(?:日期|时间)?|限期|最晚|务必于|须于)\s*[：:]?\s*(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?!\d)/
const assignedToday = /(?:[【\[](?:今天|今日|当日|当天)[】\]]|(?:截止(?:日期|时间)?|最晚)\s*[：:]?\s*(?:今天|今日|今晚)|(?:今天|今日|今晚|当日|当天).{0,28}(?:截止|到期|前完成|前提交|必须|完成|交付|提交|回复|处理|做完))/
const timeWindow = /开盘前|盘前|收盘前|会前|下班前|发布前|开盘.{0,8}(?:决策|准备|检查)/
const longTerm = /读书|读一本书|(?:阅读|读完)[《「]|(?:阅读|读完).{0,12}(?:一本书|整本书|全书|专著)|长期|持续跟进|(?:每周|每月)(?:复盘|练习|学习|阅读)/

function statedDate(text) {
  const match = deadlineDate.exec(text)
  if (!match) return ''
  const [, year, month, day] = match
  const date = year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0')
  const stamp = Date.parse(date)
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === date ? date : ''
}

export function suggestSchedule(title, summary, receivedAt) {
  const timing = title + '\n' + summary
  const date = statedDate(timing)
  if (date) return date
  if (assignedToday.test(timing)) return localDay(receivedAt)
  if (timeWindow.test(title)) return 'timed'
  if (longTerm.test(title)) return 'long'
  return 'unplanned'
}

export function effectivePriority(priority, automatic, title, summary) {
  if (!automatic || priority !== '普通') return priority
  const explicit = /(?:^|\n)\s*(?:优先级|重要性)\s*[：:]\s*(高|普通|低)(?:\s|$)/.exec(summary)
  if (explicit) return explicit[1]
  return /(?:^|[【\[])(?:紧急|重要|高优先级)(?:[】\]：:\s]|$)|紧急(?:修复|处理|响应|排查)|阻塞(?:发布|上线|交付)/.test(title)
    ? '高' : '普通'
}
