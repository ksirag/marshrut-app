let metadata;
function tileSource() {
  if (!metadata) metadata = fetch('https://tiles.openfreemap.org/planet').then(async response => {
    if (!response.ok) throw new Error('Map metadata unavailable');
    const info = await response.json();
    if (!info.tiles?.[0]?.startsWith('https://tiles.openfreemap.org/')) throw new Error('Missing map source');
    return {url: info.tiles[0], maxDataZoom: info.maxzoom || 14};
  }).catch(error => { metadata = undefined; throw error; });
  return metadata;
}

export async function streetMap(fallback) {
  const source = await tileSource();
  const {leafletLayer, PolygonSymbolizer, LineSymbolizer, LineLabelSymbolizer, GroupSymbolizer,
    OffsetTextSymbolizer, CenteredTextSymbolizer, CircleSymbolizer} = protomapsL;
  const fill = (dataLayer, color, filter) => ({dataLayer, filter, symbolizer:new PolygonSymbolizer({fill:color})});
  const green = new Set(['park','forest','wood','grass','garden','recreation_ground','grassland','cemetery']);
  const road = (classes, color, size) => ({dataLayer:'transportation', filter:(_z,f)=>classes.includes(f.props.class),
    symbolizer:new LineSymbolizer({color, width:z=>Math.max(0.65, Math.min(20, size * 2 ** ((z-16)*0.65)))})});
  const paintRules = [
    fill('landuse','#384a62'),fill('landcover','#285545',(_z,f)=>green.has(f.props.class) || green.has(f.props.subclass)),
    fill('park','#205744'),fill('landuse','#285744',(_z,f)=>green.has(f.props.class)),fill('water','#203850'),
    fill('building','#465d78'),
    road(['path','track'],'#54647a',1.25),road(['service'],'#526378',2),
    road(['minor','tertiary','secondary','primary','trunk','motorway'],'#293649',6.8),
    road(['minor','tertiary'],'#778496',4.4),road(['secondary','primary','trunk','motorway'],'#8793a1',5.7),
    road(['rail','transit'],'#647184',1.4)
  ];
  const text = {labelProps:['name:ru','name'], stroke:'#263248', width:2.6, font:'600 12px sans-serif'};
  const poiColor = (_z,f) => {
    const kind = String(f.props.class)+'/'+String(f.props.subclass);
    if (/park|garden|sport|pitch/.test(kind)) return '#90d88d';
    if (/hotel|museum|theatre|attraction|lodging/.test(kind)) return '#c4a4e7';
    if (/restaurant|food|cafe|bar|bakery|shop/.test(kind)) return '#ffbc80';
    return '#b1c2df';
  };
  const landmark = /restaurant|food|cafe|bar|bakery|hotel|museum|theatre|attraction|lodging|park|university|college|station/;
  const labels = [
    {dataLayer:'place', maxzoom:14, symbolizer:new CenteredTextSymbolizer({...text,fill:'#e5e9ef',font:'600 14px sans-serif'})},
    {dataLayer:'transportation_name',minzoom:12,symbolizer:new LineLabelSymbolizer({...text,fill:'#d9e3ed',repeatDistance:260})},
    {dataLayer:'poi',minzoom:15,filter:(z,f)=>!!f.props.name && (landmark.test(f.props.class+'/'+f.props.subclass) || (f.props.rank ?? 20) <= (z >= 17 ? 9 : 5)),
      symbolizer:new GroupSymbolizer([new CircleSymbolizer({radius:4.2,fill:poiColor,stroke:'#263248',width:1.3}),
        new OffsetTextSymbolizer({...text,fill:poiColor,offsetX:8,offsetY:3,maxLineChars:19})])},
    {dataLayer:'park', minzoom:13,symbolizer:new CenteredTextSymbolizer({...text,fill:'#9bd895'})}
  ];
  const tiles = leafletLayer({...source, backgroundColor:'#34455c', paintRules, labelRules:labels,
    attribution:'', devicePixelRatio:Math.min(2,window.devicePixelRatio || 1)});
  // The canvas renderer treats a failed data request as an empty tile. Switch providers on real errors.
  const tileLoader = tiles.views.get('').tileCache.source;
  const get = tileLoader.get.bind(tileLoader);
  tileLoader.get = async (...args) => {
    try { return await get(...args); }
    catch (error) { if (error.name !== 'AbortError') fallback(); throw error; }
  };
  return tiles;
}
