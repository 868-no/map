import { describe, expect, it } from 'vitest'
import { cleanTitle, nodeIdOf, parseStatus, STATUS_MAX, statusArg, statusLink, statusQuery, TITLE_MAX } from '../src/status/link'

const parse = (q: string) => parseStatus(new URLSearchParams(q))

describe('the status page link (D-240)', () => {
  it('carries the nodes bare, in order, and reads them back', () => {
    const list = { nodes: ['!4e95f741', '!0000000a'], region: null, title: '' }
    expect(statusLink(list, 'https://map.example')).toBe('https://map.example/status?nodes=4e95f741,0000000a')
    expect(parse('nodes=4e95f741,0000000a')).toEqual(list)
    expect(statusArg(list)).toBe('!4e95f741,!0000000a')
  })

  it('takes ids with or without the !, in either case, once each, and ignores the rest', () => {
    expect(parse('nodes=!4E95F741,4e95f741, a1b2c3d4 ,nope,12345,,123456789').nodes).toEqual(['!4e95f741', '!a1b2c3d4'])
    // A link whose commas were percent-encoded on the way is the same link.
    expect(parse('nodes=4e95f741%2Ca1b2c3d4').nodes).toEqual(['!4e95f741', '!a1b2c3d4'])
    expect(nodeIdOf(' !ABCDEF12 ')).toBe('!abcdef12')
    expect(nodeIdOf('abcdef1')).toBeNull()
  })

  it('lists at most STATUS_MAX nodes', () => {
    const ids = Array.from({ length: STATUS_MAX + 5 }, (_, k) => k.toString(16).padStart(8, '0'))
    expect(parse(`nodes=${ids.join(',')}`).nodes).toHaveLength(STATUS_MAX)
  })

  it('names a region instead, which wins over ids; an unknown region is none', () => {
    expect(parse('region=Tr%C3%B8ndelag&nodes=4e95f741')).toEqual({ nodes: [], region: 'Trøndelag', title: '' })
    expect(statusLink({ nodes: [], region: 'Trøndelag', title: '' }, 'https://map.example')).toBe('https://map.example/status?region=Tr%C3%B8ndelag')
    expect(statusArg({ nodes: [], region: 'Østlandet', title: '' })).toBe('region:Østlandet')
    expect(parse('region=Atlantis&nodes=4e95f741')).toEqual({ nodes: ['!4e95f741'], region: null, title: '' })
  })

  it('keeps a heading to one clean line', () => {
    expect(parse('nodes=4e95f741&title=Trondheim+backbone').title).toBe('Trondheim backbone')
    expect(cleanTitle('  a\n\tb\u0007 c  ')).toBe('a b c')
    expect([...cleanTitle('x'.repeat(TITLE_MAX + 20))]).toHaveLength(TITLE_MAX)
    expect(statusQuery({ nodes: ['!4e95f741'], region: null, title: 'Røros & omegn' })).toBe('nodes=4e95f741&title=R%C3%B8ros%20%26%20omegn')
    expect(parse(statusQuery({ nodes: ['!4e95f741'], region: null, title: 'Røros & omegn' })).title).toBe('Røros & omegn')
  })

  it('keeps the period beside the list, and nothing for an empty list', () => {
    expect(statusQuery({ nodes: ['!4e95f741'], region: null, title: '' }, new URLSearchParams({ duration: '336h' }))).toBe('nodes=4e95f741&duration=336h')
    expect(statusLink({ nodes: [], region: null, title: '' }, 'https://map.example')).toBe('https://map.example/status')
    expect(statusArg({ nodes: [], region: null, title: '' })).toBe('')
  })
})
