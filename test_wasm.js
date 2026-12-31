const fs=require('fs');
WebAssembly.instantiate(fs.readFileSync(__dirname+'/web/racer.wasm'),{}).then(({instance})=>{
  const e=instance.exports; if(e.__wasm_call_ctors)e.__wasm_call_ctors();
  const ptr=e.blood_alloc(16384,16)>>>0;
  const h=e.racer_new(0,3,1); console.log('handle',h);
  console.log('track floats',e.racer_track(0,ptr,4096));
  console.log('step',e.racer_step(h,1,0,0,0,600));
  const n=e.racer_snapshot(h,ptr,4096);
  console.log('snap',n,Array.from(new Float32Array(e.memory.buffer,ptr,24)));
  e.racer_free(h);
});
