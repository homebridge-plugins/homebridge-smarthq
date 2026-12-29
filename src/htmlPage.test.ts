import { describe, expect, it } from 'vitest'

import { parseHtml } from './htmlPage.js'

const page = parseHtml(`<html><head><title> Sign &amp; In </title><meta name="_csrf" content="from-meta"></head><body>
<form id="first" name="one"><input name="state" value="a&amp;b"><input name="empty"><input value="no name">
<input type="checkbox" name="off" value="1"><input type="checkbox" name="ticked" checked>
<input type="submit" name="go" value="Go"><input name="gone" value="x" disabled></form>
<form name="two" action="/next"><div><input id="totpCode" name="code"></div></form></body></html>`)

describe('parseHtml', () => {
  it('finds elements by id, by tag and by attribute', () => {
    expect(page.byId('first')?.attr('name')).toBe('one')
    expect(page.byId('missing')).toBeUndefined()
    expect(page.all('form').map(form => form.attr('name'))).toEqual(['one', 'two'])
    expect(page.all('form', { name: 'two' })[0].attr('action')).toBe('/next')
    expect(page.all('meta', { name: '_csrf' })[0].attr('content')).toBe('from-meta')
  })

  it('reads text and values the way the page means them', () => {
    expect(page.all('title')[0].text().trim()).toBe('Sign & In')
    expect(page.byId('first')?.inputValues()).toEqual({
      state: 'a&b',
      empty: '',
      off: '1',
      ticked: 'on',
      go: 'Go',
      gone: 'x',
    })
  })

  it('submits what a browser submits', () => {
    expect(page.byId('first')?.submittedValues()).toEqual({ state: 'a&b', empty: '', ticked: 'on' })
  })

  it('reads an empty or broken page without an error', () => {
    expect(parseHtml('').all('form')).toEqual([])
    expect(parseHtml('<form id="a"><input name="b" value="c"').byId('a')?.inputValues()).toEqual({})
  })
})
