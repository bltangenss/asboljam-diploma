import type {Context,Row} from './shared';

export function matchesWorkspaceSource(report:Row,c:Context){
 const dc=c.dataContext;
 if(!dc||dc.data_origin!==report.data_origin||dc.usage_mode!==report.usage_mode)return false;
 if(report.data_origin==='SYNTHETIC')return report.usage_mode==='DEMO'&&dc.source===null&&report.source===null;
 const expected=dc.source,actual=report.source;
 return report.data_origin==='REAL'&&['TEST','PILOT'].includes(report.usage_mode)&&!!expected&&!!actual&&
  expected.branch_id===c.branch&&actual.branch_id===c.branch&&
  typeof actual.source_id==='string'&&actual.source_id.length>0&&actual.source_id===expected.source_id&&
  typeof actual.mapping_version==='string'&&actual.mapping_version.length>0&&actual.mapping_version===expected.mapping_version&&
  actual.purpose===expected.purpose&&actual.purpose===(report.usage_mode==='PILOT'?'pilot':'test_fixture')&&
  Number.isSafeInteger(actual.version)&&actual.version>0&&String(actual.version)===String(expected.version);
}
