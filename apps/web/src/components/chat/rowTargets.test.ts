import {test} from 'node:test';
import {deepStrictEqual as equal} from 'node:assert/strict';
import {rowTargets} from './rowTargets';
import type {Link} from './workspaceModel';

const link:Link={name:'ad_breakdown',level:'campaign',seq:17,clientId:'a',kind:'bookings',period:'2026-01-01 – 2026-01-07'};
const client:Link={...link,name:'client_summary',level:undefined};
const booking:Link={...client,name:'booking_breakdown'};
const contact:Link={...client,name:'lead_sources'};
const id='00000000-0000-4000-8000-000000000005';
function resolve(headers:string[],row:string[],column?:number,links=[link]){
  return rowTargets('chat',links,headers,row,c=>c==='a'?'Sample':'Second',column).map(t=>t.filters);
}
test('View on an advertising row opens the entity first. A metric goes to its own records only',()=>{
  const headers=['Campaign','Ad set ID','Leads','Bookings'];
  const values=['Spring',id,'7','3'];
  equal(resolve(headers,values).map(f=>[f.entity,f.recordId,f.metric]),[
    ['ad_set',id,undefined],['ad_set',id,'bookings'],['ad_set',id,'leads']]);
  equal(resolve(headers,values,2),[{kind:'entity',entity:'ad_set',recordId:id,metric:'leads'}]);
  equal(resolve(headers,values,3),[{kind:'entity',entity:'ad_set',recordId:id,metric:'bookings',statuses:undefined}]);
  equal(resolve(['Campaign','Leads'],['Spring','7'])[0],{kind:'entity',entity:'campaign',matchName:'Spring'});
});
test('single records and daily groups keep their own identifiers and constraints',()=>{
  equal(resolve(['Contact ID'],[id]),[{kind:'entity',entity:'contact',recordId:id}]);
  equal(resolve(['Lead ID'],[id]),[{kind:'entity',entity:'lead',recordId:id}]);
  equal(resolve(['Booking ID'],[id]),[{kind:'bookings',mode:'rows',bookingId:id}]);
  equal(resolve(['Date','Leads','Contacts'],['2026-01-01','15','30'],2,[client]),[{kind:'entity',entity:'contact',day:'2026-01-01'}]);
  equal(resolve(['Client','Bookings'],['Sample','4'],1,[client])[0].kind,'bookings');
});
test('GHL source report links its contact metric to GHL and preserves the original source label',()=>{
  const src=contact;
  const headers=['Source','Leads','Bookings'],row=['Social Ads','12','7'];
  equal(resolve(headers,row,1,[src]),[{kind:'entity',entity:'contact',source:'Social Ads'}]);
  equal(resolve(headers,row,2,[src]),[{kind:'bookings',mode:'rows',dimension:'source',key:'Social Ads'}]);
});
test('ambiguous and unsupported rows never fall back to broader client results',()=>{
  equal(resolve(['Campaign','Device','Leads'],['Spring','Mobile','2'],2),[]);
  equal(resolve(['Client','Segment','Bookings'],['Sample','New','10'],2),[]);
  equal(resolve(['Client','City','Bookings'],['Sample','Delhi','7']),[]);
  equal(resolve(['Campaign','Leads'],['Spring','5'],1,[link,{...link,clientId:'b'}]),[]);
  equal(resolve(['Source','Service','Bookings'],['DM','Tint','2'],2),[]);
  equal(resolve(['Ad','Source','Leads'],['Spring','DM','2'],2),[]);
  equal(resolve(['Ad','Leads'],['Total','2'],1),[]);
  equal(resolve(['Client','Leads'],['Second','4'],1),[]);
});

test('canonical headers, compound dimensions and exact rollups preserve the booking scope',()=>{
  for(const key of ['lead_source','Lead_source',' lead   SOURCE ','Source']){
    equal(resolve([key,'Bookings'],['DM','2'],1,[booking]),[{kind:'bookings',mode:'rows',dimension:'source',key:'dm'}]);
    equal(resolve([key,'Service','Bookings'],['DM','Tint','2'],2,[booking]),[]);
    equal(resolve([key,'Unknown field','Bookings'],['DM','X','2'],undefined,[booking]),[]);
    equal(resolve([key,'Bookings'],['','3'],1,[booking]),[]);
  }
  equal(resolve(['Service','Bookings'],['All Season Tint','3'],1,[booking])[0]?.key,'All Season Tint');
  equal(resolve(['Service','Bookings'],['Total Care','3'],1,[booking])[0]?.key,'Total Care');
  equal(resolve(['Booking_status','Bookings'],['No show','2'],1,[booking])[0]?.key,'noshow');
  equal(resolve(['Source','Bookings'],['Grand Total','8'],1,[booking]),[{kind:'bookings',mode:'rows',dimension:undefined,key:undefined}]);
});
test('only actual daily count columns for the full saved period allow a period-wide link',()=>{
  const days={...client,period:'2026-12-09 – 2026-12-11'};
  const headers=['Client','Dec 9','December 10','2026-12-11','Total'];
  equal(resolve(headers,['Sample','1','2','3','6'],undefined,[days])[0]?.kind,'bookings');
  equal(resolve(headers,['Sample','Delhi','2','3','6'],undefined,[days]),[]);
  equal(resolve(['Client','Dec 10','Total'],['Sample','2','2'],undefined,[days]),[]);
  for(const invalid of ['Region 1','Delhi 2','Feb 29','2026-02-29','Jan 0','Dec 32','Oct 1']){
    for(const col of [undefined,2]) {
      equal(resolve(['Client',invalid,'Bookings'],['Sample','Delhi','2'],col,[client]),[]);
      equal(resolve(['Client',invalid,'Bookings'],['Sample','2','2'],col,[{...days,period:'2026-02-28 – 2026-02-28'}]),[]);
    }
  }
  equal(resolve(['Day','Bookings'],['2026-02-29','5'],1,[booking]),[]);
  equal(resolve(['Client','Feb 29','Total'],['Sample','1','1'],undefined,
    [{...days,period:'2024-02-29 – 2024-02-29'}])[0]?.kind,'bookings');
  equal(resolve(['Client','Dec 31','Jan 1','Total'],['Sample','1','2','3'],undefined,
    [{...days,period:'2025-12-31 – 2026-01-01'}])[0]?.kind,'bookings');
});
test('daily View and Bookings accept formatted counts and padded days without guessing malformed values',()=>{
  const days={...client,period:'2026-12-09 – 2026-12-10'};
  for (const column of [undefined,3]) {
    const target=(day:string,count:string)=>resolve(['Client',day,'Dec 10','Bookings'],
      ['Sample',count,'2','1,252'],column,[days]);
    for (const day of ['Dec 9','Dec 09','December 09','2026-12-09']) {
      for (const count of ['1250','1,250','1250.0','1,250.00','+1,250']) {
        equal(target(day,count),[{kind:'bookings',mode:'rows',dimension:undefined,key:undefined}]);
      }
    }
    for (const count of ['1,25','1,,250','-1250','1250.1','1,250.','1 250x','1,250%','—','']) {
      equal(target('Dec 09',count),[]);
    }
    for (const day of ['Dec 009','Dec 00','Dec 08','Region 09','Dec 10','2026-12-32']) {
      equal(target(day,'1,250'),[]);
    }
  }
});
test('implicit and explicit ad levels must agree on the same saved scope in either order',()=>{
  const implicit={...link,level:undefined};
  const ad={...link,level:'ad',seq:20};
  const wider={...ad,period:'2026-01-01 – 2026-01-31'};
  for(const links of [[implicit,wider],[wider,implicit]]) {
    for(const col of [undefined,1,2]) equal(resolve(['Ad','Bookings','Leads'],['Spring','4','2'],col,links),[]);
  }
  equal(resolve(['Ad','Bookings'],['Spring','4'],1,[implicit,ad]).length,1);
});
test('conflicting aliases never pick the first record identifier',()=>{
  const other='00000000-0000-4000-8000-000000000006';
  for(const names of [['Ad ID','Creative ID'],['Adset ID','ad_set_id'],['Contact ID','GHL Contact ID'],
    ['Booking ID','Appointment ID'],['Task ID','Creative Task ID'],['Ad','Creative name']]) {
    for(const col of [undefined,2]) equal(resolve([...names,'Bookings'],[id,other,'2'],col),[]);
  }
  equal(resolve(['Creative ID','Bookings'],[id,'2'],1)[0]?.recordId,id);
  equal(resolve(['Adset Name','Leads'],['Spring','4'],1)[0]?.entity,'ad_set');
});
test('GHL lead totals stay contacts, mixed sources, periods and statuses are ambiguous',()=>{
  for (const [h,v] of [['Client','Sample'],['Source','Total'],['Lead_source','All leads']]) {
    equal(resolve([h,'Leads'],[v,'10'],1,[contact]),[{kind:'entity',entity:'contact',source:undefined}]);
  }
  const later={...booking,seq:20,period:'2026-01-08 – 2026-01-14'};
  for(const sources of [[contact,later],[contact,booking],[booking,later],[contact,{...contact,period:later.period}]]){
    equal(resolve(['Source','Bookings'],['DM','2'],1,sources),[]);
    equal(resolve(['Source','Leads'],['DM','3'],1,sources),[]);
  }
  const creative={...link,name:'creative_performance',level:'ad',statuses:['new']};
  equal(resolve(['Ad','Bookings'],['Sample','8'],1,[creative,{...creative,seq:18,statuses:['confirmed']}]),[]);
  equal(resolve(['Ad','Bookings'],['Sample','8'],1,[creative,{...creative,seq:18}]).length,1);
  equal(resolve(['Ad','Booking_status','Bookings'],['Sample','new','8'],2,[creative]),[]);
  equal(resolve(['Client','Bookings'],['Sample','4'],1,[link]),[]);
});

test('advertising totals never request an entity by subtotal name', () => {
  for (const column of [undefined, 1]) {
    equal(resolve(['Campaign', 'Leads'], ['Total for campaigns with spend', '843'], column), []);
    equal(resolve(['Campaign', 'Leads'], ['All campaigns', '843'], column), []);
  }
  equal(resolve(['Campaign', 'Leads'], ['Total Care', '9'])[0].matchName, 'Total Care');
});
