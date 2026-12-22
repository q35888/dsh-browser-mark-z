import React, { useLayoutEffect, useRef, useState } from 'react'

/**
 * 滑块分段切换器（参考英语健身房 SlidingTabs 动效与克制手感）。
 */
export function SlidingTabs({ items, value, onChange, ariaLabel, className = '' }) {
  const listRef = useRef(null)
  const itemRefs = useRef({})
  const [slider, setSlider] = useState({ left: 0, width: 0, ready: false })

  useLayoutEffect(() => {
    const measure = () => {
      const el = itemRefs.current[value]
      if (!el) return
      const left = el.offsetLeft
      const width = el.offsetWidth
      setSlider((prev) =>
        prev.ready && prev.left === left && prev.width === width ? prev : { left, width, ready: true },
      )
    }
    measure()
    const raf = requestAnimationFrame(measure)
    let ro = null
    if (typeof ResizeObserver === 'function' && listRef.current) {
      ro = new ResizeObserver(measure)
      ro.observe(listRef.current)
    }
    return () => {
      cancelAnimationFrame(raf)
      if (ro) ro.disconnect()
    }
  }, [value, items.length])

  return (
    <div
      ref={listRef}
      className={`bm-seg ${slider.ready ? 'has-slider' : ''} ${className}`}
      role="tablist"
      aria-label={ariaLabel}
    >
      {slider.ready ? (
        <span
          className="bm-seg-thumb"
          aria-hidden="true"
          style={{ transform: `translateX(${slider.left}px)`, width: `${slider.width}px` }}
        />
      ) : null}
      {items.map((item) => {
        const active = item.id === value
        return (
          <button
            key={item.id}
            ref={(el) => {
              itemRefs.current[item.id] = el
            }}
            type="button"
            role="tab"
            aria-selected={active ? 'true' : 'false'}
            className={`bm-seg-btn${active ? ' active' : ''}`}
            title={item.title}
            onClick={() => onChange(item.id)}
          >
            {item.icon ? <span className="bm-seg-icon">{item.icon}</span> : null}
            <span>{item.label}</span>
          </button>
        )
      })}
    </div>
  )
}
