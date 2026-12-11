export type AnalyticsDays = 7 | 30 | 90;
export interface AuctionAnalytics {
  days:AnalyticsDays; recordedSince:string; generatedAt:string;
  views:number; sessions:number; bids:number; activeVisitors:number;
  series:readonly {date:string;views:number;sessions:number;bids:number}[];
  sources:readonly {name:string;views:number}[];
}
const object=(value:unknown):Record<string,unknown> => {
  if (!value || typeof value!=='object' || Array.isArray(value)) throw new Error('invalid_response');
  return value as Record<string,unknown>;
};
const count=(value:unknown):number => {
  if (typeof value!=='number' || !Number.isSafeInteger(value) || value<0) throw new Error('invalid_response');
  return value;
};
const day=(value:unknown):string => {
  if (typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('invalid_response');
  const n=Date.parse(value+'T00:00:00.000Z');
  if (!Number.isFinite(n) || new Date(n).toISOString().slice(0,10)!==value) throw new Error('invalid_response');
  return value;
};

/** Server totals are displayed as received. Days before collection started are rendered as unavailable. */
export function parseAuctionAnalytics(value:unknown, days:AnalyticsDays):AuctionAnalytics {
  const data=object(value);
  if (data['site']!=='repertica-auctions' || data['days']!==days || !Array.isArray(data['series'])
      || data['series'].length!==days || !Array.isArray(data['sources']) || data['sources'].length>5) throw new Error('invalid_response');
  const generatedAt=data['generatedAt'];
  if (typeof generatedAt!=='string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(generatedAt)
      || !Number.isFinite(Date.parse(generatedAt)) || new Date(generatedAt).toISOString()!==generatedAt) throw new Error('invalid_response');
  const series=data['series'].map(item=>{const row=object(item); return {date:day(row['date']),views:count(row['views']),sessions:count(row['sessions']),bids:count(row['bids'])};});
  if (series.some((row,index)=>index>0 && Date.parse(row.date+'T00:00:00Z')-Date.parse(series[index-1].date+'T00:00:00Z')!==86_400_000)) throw new Error('invalid_response');
  const sourceNames=['direct','repertica','search','social','other'];
  const sources=data['sources'].map(item=>{const row=object(item); if (typeof row['name']!=='string' || !sourceNames.includes(row['name'])) throw new Error('invalid_response');
    return {name:row['name'],views:count(row['views'])};});
  if (new Set(sources.map(item=>item.name)).size!==sources.length) throw new Error('invalid_response');
  return {days,recordedSince:day(data['recordedSince']),generatedAt,views:count(data['views']),sessions:count(data['sessions']),
    bids:count(data['bids']),activeVisitors:count(data['activeVisitors']),series,sources};
}
