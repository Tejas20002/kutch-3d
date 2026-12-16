import { useEffect, useState } from 'react'
import { istNow, hasLiveKey } from './traffic.js'
import { SIGHTS } from './sights.js'
import Search from './Search.jsx'

const MOOD = {
  heavy: { label: 'Heavy traffic', sub: 'Roads jammed, queues at every signal', cls: 'heavy' },
  moderate: { label: 'Moderate traffic', sub: 'Steady flow across the town', cls: 'moderate' },
  peaceful: { label: 'Peaceful', sub: 'Quiet roads, birds over the town', cls: 'peaceful' },
}

function Seg({ value, set, options }) {
  return (
    <div className="seg">
      {options.map(([k, l]) => (
        <button key={k} className={value === k ? 'on' : ''} onClick={() => set(k)}>
          {l}
        </button>
      ))}
    </div>
  )
}

const num = (n) => n.toLocaleString('en-IN')

export default function Overlay(props) {
  const { district, towns, activeTown, traffic, override, setOverride, timeMode, setTimeMode, showTraffic, setShowTraffic, showTransit, setShowTransit, showLines, setShowLines, hover, activeSight, onSelectSight, onSelectTown, onHome, searchPin, onSearch } = props
  const [now, setNow] = useState(istNow())
  const narrow = typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches
  const [ctlOpen, setCtlOpen] = useState(!narrow)
  const [listOpen, setListOpen] = useState(!narrow)
  const [tab, setTab] = useState('sights')
  const [creditsOpen, setCreditsOpen] = useState(!narrow)
  useEffect(() => {
    const id = setInterval(() => setNow(istNow()), 1000)
    return () => clearInterval(id)
  }, [])
  const mood = MOOD[traffic?.mood || 'moderate']
  const sight = activeSight != null ? SIGHTS[activeSight] : null
  const n = SIGHTS.length
  const loaded = new Set(towns.filter((t) => !t.light).map((t) => t.slug))
  const buildings = towns.reduce((a, t) => a + t.buildingCount, 0)
  const heights = towns.find((t) => t.heights)?.heights

  return (
    <div className="overlay">
      <div className="panel top-left">
        <div className="title">
          Kutch <span className="live-dot" /> <span className="live">3D</span>
          <button className="fold" onClick={() => setCtlOpen((v) => !v)} aria-label="Toggle controls">
            {ctlOpen ? '–' : '+'}
          </button>
        </div>
        <div className="byline">The whole district in 3D</div>
        <div className="clock">
          {now.date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })} IST ·{' '}
          {now.date.toLocaleDateString('en-IN', { weekday: 'long' })}
        </div>
        {activeTown ? (
          <div className={'mood ' + mood.cls}>
            <div className="mood-label">
              {activeTown.name} · {mood.label}
            </div>
            <div className="mood-sub">
              {mood.sub} · {num(activeTown.buildingCount)} buildings
            </div>
            {traffic && (
              <div className="meter">
                <div style={{ width: `${Math.round(traffic.overall * 100)}%` }} />
              </div>
            )}
          </div>
        ) : (
          <div className="mood peaceful">
            <div className="mood-label">Kutch district</div>
            <div className="mood-sub">
              {district ? (
                <>
                  {num(district.areaKm2)} km² of land · {num(district.stats.roadKm)} km of main roads · {district.towns.length} towns and {num(district.stats.villages)} villages
                  {district.tiles && <> · houses of every village appear as you come close</>}
                </>
              ) : (
                'Loading the map…'
              )}
            </div>
          </div>
        )}
        {ctlOpen && (
          <>
            <button className="home" onClick={onHome}>
              Show all of Kutch
            </button>
            <div className="ctl-label">Sky</div>
            <Seg value={timeMode} set={setTimeMode} options={[['now', 'Now'], ['day', 'Day'], ['sunset', 'Sunset'], ['night', 'Night']]} />
            <div className="ctl-label">Traffic in towns</div>
            <Seg value={override} set={setOverride} options={[['live', 'Live'], ['rush', 'Rush hour'], ['calm', 'Peaceful']]} />
            <label className="check">
              <input type="checkbox" checked={showLines} onChange={(e) => setShowLines(e.target.checked)} /> Road and railway lines from far away
            </label>
            <label className="check">
              <input type="checkbox" checked={showTraffic} onChange={(e) => setShowTraffic(e.target.checked)} /> Traffic colours on town roads
            </label>
            <label className="check">
              <input type="checkbox" checked={showTransit} onChange={(e) => setShowTransit(e.target.checked)} /> Bus stops and bus stations
            </label>
            <div className="legend">
              <span style={{ background: '#ec9336' }} /> Highway <span style={{ background: '#f6c453' }} /> Main road <span style={{ background: '#5b5750' }} /> Railway{' '}
              <span style={{ background: '#a4472f' }} /> District border
            </div>
            <div className="legend">
              <span style={{ background: '#ebe7da', outline: '1px solid #ccc' }} /> Rann (salt) <span style={{ background: '#b5c187' }} /> Farmland <span style={{ background: '#c6c18d' }} /> Grassland{' '}
              <span style={{ background: '#517b4c' }} /> Mangrove
            </div>
            {activeTown && (
              <div className="source">
                {traffic?.source === 'tomtom' ? (
                  <>
                    <b>Real-time</b> TomTom traffic · updated {traffic.updatedAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                  </>
                ) : override === 'live' ? (
                  <>
                    Traffic is simulated from a typical day at this hour
                    {!hasLiveKey && <> · add VITE_TOMTOM_KEY for real live data</>}
                    {traffic?.error && <> · live fetch failed: {traffic.error}</>}
                  </>
                ) : (
                  <>Preview mode</>
                )}
              </div>
            )}
            {activeTown && showTraffic && (
              <div className="legend">
                <span style={{ background: '#2ecc71' }} /> Free <span style={{ background: '#f5a524' }} /> Slow <span style={{ background: '#e5383b' }} /> Jam{' '}
                <span style={{ background: '#8a0f14' }} /> Stopped
              </div>
            )}
          </>
        )}
      </div>

      <Search district={district} towns={towns} onPick={onSearch} />

      <div className="panel sights">
        <div className="sights-title">
          <span className={'tab' + (tab === 'sights' ? ' on' : '')} onClick={() => (setTab('sights'), setListOpen(true))}>
            Best of Kutch
          </span>
          <span className={'tab' + (tab === 'towns' ? ' on' : '')} onClick={() => (setTab('towns'), setListOpen(true))}>
            Towns in 3D
          </span>
          <span className="fold-ic" onClick={() => setListOpen((v) => !v)}>
            {listOpen ? '–' : '+'}
          </span>
        </div>
        {listOpen && tab === 'sights' && (
          <ol>
            {SIGHTS.map((s, i) => (
              <li key={s.name} className={activeSight === i ? 'on' : ''} onClick={() => (onSelectSight(i), narrow && setListOpen(false))}>
                <span className="n">{i + 1}</span>
                <span className="nm">{s.name}</span>
                <span className="tg">{s.tag}</span>
              </li>
            ))}
          </ol>
        )}
        {listOpen && tab === 'towns' && (
          <ol>
            {(district?.towns ?? []).map((t) => (
              <li key={t.slug} className={activeTown?.slug === t.slug ? 'on' : ''} onClick={() => (onSelectTown(t), narrow && setListOpen(false))}>
                <span className={'n town' + (loaded.has(t.slug) ? ' in' : '')} />
                <span className="nm">{t.name}</span>
                <span className="tg">{loaded.has(t.slug) ? 'in 3D now' : ''}</span>
              </li>
            ))}
          </ol>
        )}
        {tab === 'sights' && (
          <div className="tour">
            <button onClick={() => onSelectSight(activeSight == null ? n - 1 : (activeSight + n - 1) % n)}>‹ Prev</button>
            <button onClick={() => onSelectSight(activeSight == null ? 0 : (activeSight + 1) % n)}>Next ›</button>
          </div>
        )}
      </div>

      {sight && (
        <div className="panel sight-card">
          <div className="sc-tag">
            {sight.tag}
            {sight.approx && ' · approx. location'}
          </div>
          <div className="sc-name">{sight.name}</div>
          <div className="sc-blurb">{sight.blurb}</div>
          <button className="sc-close" onClick={() => onSelectSight(null)}>
            ×
          </button>
        </div>
      )}
      {!sight && searchPin && !searchPin.inside && (
        <div className="panel sight-card">
          <div className="sc-tag">Outside Kutch</div>
          <div className="sc-name">{searchPin.label}</div>
          <div className="sc-blurb">This place is beyond the district, so the pin stands on the plain map with nothing drawn around it.</div>
        </div>
      )}

      {hover && (
        <div className="panel hover">
          <b>
            {hover.name}
            {hover.ref && hover.ref !== hover.name ? ' · ' + hover.ref : ''}
          </b>
          <span>
            {hover.town ? (
              <>
                {hover.c > 0.65 ? 'Jammed' : hover.c > 0.35 ? 'Slow' : 'Moving freely'} · {Math.round(hover.c * 100)}% congestion ·{' '}
              </>
            ) : (
              <>{hover.type.replace('_', ' ')} road · </>
            )}
            {hover.lanes} lane{hover.lanes > 1 ? 's' : ''} each way
          </span>
        </div>
      )}

      {narrow && (
        <button className="attrib-btn" onClick={() => setCreditsOpen((v) => !v)} aria-label="Map data credits" aria-expanded={creditsOpen}>
          {creditsOpen ? '×' : 'i'}
        </button>
      )}
      <div className="attrib" hidden={!creditsOpen}>
        {buildings > 0 && <>{num(buildings)} buildings in 3D now · </>}
        {district?.release && (
          <>
            <a href="https://overturemaps.org" target="_blank" rel="noreferrer">
              Overture Maps
            </a>{' '}
            {district.release.slice(0, 10)} ·{' '}
          </>
        )}
        {heights && (
          <>
            Heights:{' '}
            <a href="https://doi.org/10.5194/essd-16-5357-2024" target="_blank" rel="noreferrer">
              {heights.source}
            </a>{' '}
            ({heights.year}, {heights.license}) with a low-rise rule for Kutch ·{' '}
          </>
        )}
        {district?.relief && <>Hill heights: Mapzen Terrain Tiles (SRTM) · </>}
        Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors · Land cover: ESA WorldCover
        {traffic?.source === 'tomtom' && <> · Traffic © TomTom</>}
      </div>
    </div>
  )
}
