const pstShortDate = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'America/Los_Angeles',
})

export function formatPstShortDate(date: Date) {
  return pstShortDate.format(date)
}
