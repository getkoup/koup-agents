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
  equal(resolve(['Client','Dec 9','Dec 10','Dec 11','Total'],['Sample','1','2','3','6'],undefined,[client])[0]?.kind,'bookings');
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
