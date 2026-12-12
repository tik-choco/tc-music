import { expect, it } from 'vitest'
import { en, ja, translator } from './i18n'

it('ships both locales with complete matching keys and interpolation variables', () => {
  expect(Object.keys(ja).sort()).toEqual(Object.keys(en).sort())
  for (const key of Object.keys(en) as (keyof typeof en)[]) {
    expect(ja[key].trim()).not.toBe('')
    expect(en[key].trim()).not.toBe('')
    const placeholders = (text: string) => [...text.matchAll(/\{[a-z]+\}/gi)].map(match => match[0]).sort()
    expect(placeholders(ja[key])).toEqual(placeholders(en[key]))
  }
  expect(translator('ja')('disclosure', { provider: 'Dummy' })).toContain('Dummy')
  expect(translator('en')('disclosure', { provider: 'Dummy' })).not.toContain('{provider}')
})
