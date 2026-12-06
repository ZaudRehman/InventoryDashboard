const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
  'Seventeen', 'Eighteen', 'Nineteen',
]

const TENS = [
  '', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety',
]

function underThousand(value: number): string {
  const parts: string[] = []
  if (value >= 100) {
    parts.push(`${ONES[Math.floor(value / 100)] ?? ''} Hundred`)
    value %= 100
  }
  if (value >= 20) {
    parts.push(TENS[Math.floor(value / 10)] ?? '')
    value %= 10
  }
  if (value > 0) parts.push(ONES[value] ?? '')
  return parts.join(' ')
}

/** English amount in words, e.g. "Seven Thousand Five Hundred Ninety Riyal Only". */
export function amountInWords(amount: number, currency = 'SAR'): string {
  const rounded = Math.round(amount * 100) / 100
  const whole = Math.floor(rounded)
  const cents = Math.round((rounded - whole) * 100)
  const billions = Math.floor(whole / 1_000_000_000)
  const millions = Math.floor((whole % 1_000_000_000) / 1_000_000)
  const thousands = Math.floor((whole % 1_000_000) / 1_000)
  const remainder = whole % 1_000

  const groups: string[] = []
  if (billions) groups.push(`${underThousand(billions)} Billion`)
  if (millions) groups.push(`${underThousand(millions)} Million`)
  if (thousands) groups.push(`${underThousand(thousands)} Thousand`)
  if (remainder) groups.push(underThousand(remainder))
  if (groups.length === 0) groups.push('Zero')

  const unit = currency === 'SAR' ? (whole === 1 ? 'Riyal' : 'Riyals') : currency
  const fraction = cents > 0 ? ` and ${cents}/100` : ''
  return `${groups.join(' ')}${fraction} ${unit} Only`
}
