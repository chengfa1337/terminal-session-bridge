import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {desktopTargets, deliverDesktop} from '../desktop.mjs';
import {selectSurface} from '../router.mjs';

test('桌面历史记录、活动终端与显式选择', () => {
  const saved = [{status:'notLoaded'}], open = [{status:'idle'}];
  assert.equal(selectSurface(null,saved),'desktop');
  assert.equal(selectSurface({daemon:true},saved),'terminal');
  assert.equal(selectSurface({daemon:false},open),'desktop');
  assert.equal(selectSurface({daemon:true},open),'ambiguous');
  assert.equal(selectSurface({daemon:true},open,'desktop'),'desktop');
  assert.equal(selectSurface({daemon:true},open,'terminal'),'terminal');
  assert.equal(selectSurface(null,open,'terminal'),null);
  assert.equal(selectSurface(null,[],'desktop'),null);
});

test('按精确 ID 核对本机桌面元数据，投递失败后不重发',async t=>{
  const pipePath='\\\\.\\pipe\\terminal-desktop-test-'+randomUUID();
  const contextThreadId=randomUUID(), id=randomUUID();
  const events=[];
  let returned=id, host='local', loseReceipt=false;
  const catalog=['read_thread','send_message_to_thread'].map(name=>({name,namespace:'test_desktop',
    inputSchema:{properties:{threadId:{},hostId:{},prompt:{},includeTurns:{}}}}));
  const server=createServer(socket=>{
    let pending=Buffer.alloc(0);
    socket.on('data',data=>{
      pending=Buffer.concat([pending,data]);
      if(pending.length<4 || pending.length<4+pending.readUInt32LE(0)) return;
      const req=JSON.parse(pending.subarray(4).toString());
      events.push(req);
      let result={tools:catalog};
      if(req.method==='tools/call'){
        const read=req.params.tool==='read_thread';
        if(!read && loseReceipt){socket.destroy();return;}
        result={success:true,contentItems:[{type:'inputText',text:JSON.stringify(read?
          {thread:{id:returned,kind:'codex',hostId:host,status:{type:'idle'}}}:{})}]};
      }
      const body=Buffer.from(JSON.stringify({id:req.id,result}));
      const header=Buffer.alloc(4); header.writeUInt32LE(body.length); socket.end(Buffer.concat([header,body]));
    });
  });
  server.listen(pipePath); await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const lookup=()=>desktopTargets(id,{registrations:()=>[{pipePath,threadId:contextThreadId}]});
  returned=randomUUID(); assert.equal((await lookup()).found.size,0);
  returned=id; host='remote'; assert.equal((await lookup()).found.size,0);
  host='local'; const matches=(await lookup()).found.get(id);
  const read=events.at(-1).params;
  assert.equal(read.threadId,contextThreadId);
  assert.deepEqual(read.arguments,{threadId:id,includeTurns:false,hostId:'local'});
  await deliverDesktop(matches,id,'两行\n正文',randomUUID());
  assert.deepEqual(events.at(-1).params.arguments,{threadId:id,prompt:'两行\n正文',hostId:'local'});
  loseReceipt=true;
  await assert.rejects(deliverDesktop(matches,id,'第二条',randomUUID()),e=>e.deliveryUnknown===true);
  assert.equal(events.filter(e=>e.params?.tool==='send_message_to_thread').length,2);
});
