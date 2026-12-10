import { describe, expect, it } from 'vitest'
import { ledGridStyle } from './useLedAlignedGrid'

describe('ledGridStyle', () => {
    it('uses the LED pitch as tile size and puts the lines mid-gap before the first cell', () => {
        // frame at 100/50 (1px border), first cell at 111/61, 12px wide, next cell 15px further: gap 3px
        expect(ledGridStyle({ left: 100, top: 50 }, { left: 111, top: 61, width: 12 }, { left: 126 })).toEqual({
            backgroundSize: '15px 15px',
            backgroundPosition: '8px 8px',
        })
    })

    it('gives no style when the cells cannot be measured', () => {
        expect(ledGridStyle({ left: 0, top: 0 }, { left: 0, top: 0, width: 0 }, { left: 0 })).toBeUndefined()
        expect(ledGridStyle({ left: 0, top: 0 }, { left: 10, top: 0, width: 20 }, { left: 20 })).toBeUndefined()
    })
})
