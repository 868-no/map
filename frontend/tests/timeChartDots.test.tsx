import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { TimeChart } from '../src/components/TimeChart'

afterEach(cleanup)

const H = 3_600_000

describe('time chart dots', () => {
  // A node reporting hourly that switches to every 12 hours: the line breaks at each long gap.
  const hourly = Array.from({ length: 60 }, (_, k): [number, number] => [k * H, 50])
  const sparse = [1, 2, 3].map((k): [number, number] => [59 * H + k * 12 * H, 40])

  it('dots a report that stands alone between gaps on a dense line, and no other', () => {
    const { container } = render(<TimeChart label="Battery" unit="%" start={0} end={96 * H} points={[...hourly, ...sparse]} />)
    expect(container.querySelectorAll('.tchart-dot')).toHaveLength(3)
  })

  it('dots nothing on a dense line without gaps, and every report on a sparse one', () => {
    const dense = render(<TimeChart label="Battery" unit="%" start={0} end={60 * H} points={hourly} />)
    expect(dense.container.querySelectorAll('.tchart-dot')).toHaveLength(0)
    cleanup()
    const few = render(<TimeChart label="Battery" unit="%" start={0} end={60 * H} points={hourly.slice(0, 10)} />)
    expect(few.container.querySelectorAll('.tchart-dot')).toHaveLength(10)
  })
})
