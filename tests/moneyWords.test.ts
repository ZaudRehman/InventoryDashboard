import { describe, expect, it } from 'vitest'
import { amountInWords } from '../src/lib/moneyWords'

describe('amountInWords', () => {
  it('writes a whole SAR amount', () => {
    expect(amountInWords(7590)).toBe('Seven Thousand Five Hundred Ninety Riyals Only')
  })

  it('writes the fractional part and singular unit', () => {
    expect(amountInWords(1.25)).toBe('One and 25/100 Riyal Only')
  })
})
