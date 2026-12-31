import { abortable } from './abort';

type Job<T>={controller:AbortController;work:Promise<T>;listeners:Set<(status:string)=>void>};

// A fresh request for the same immutable input can join an unfinished pass.
// One listener leaving must not cancel work another listener still needs.
export class SharedProbes<T>{
  private jobs=new Map<string,Job<T>>();
  run(id:string,signal:AbortSignal,start:(signal:AbortSignal,notify:(message:string)=>void)=>Promise<T>,
      progress?:(message:string)=>void):Promise<T>{
    signal.throwIfAborted();
    let job=this.jobs.get(id);
    if(!job){
      const controller=new AbortController(),listeners=new Set<(message:string)=>void>();
      const work=Promise.resolve().then(()=>{
        controller.signal.throwIfAborted();
        return start(controller.signal,msg=>listeners.forEach(send=>send(msg)));
      }).finally(()=>{
        if(this.jobs.get(id)?.controller===controller)this.jobs.delete(id);
      });
      job={controller,listeners,work};
      this.jobs.set(id,job);
    }
    const selected=job,listener=(msg:string)=>progress?.(msg);
    selected.listeners.add(listener);
    const leave=()=>{
      signal.removeEventListener('abort',leave);
      if(selected.listeners.delete(listener)&&!selected.listeners.size&&this.jobs.get(id)===selected){
        this.jobs.delete(id);
        selected.controller.abort();
      }
    };
    signal.addEventListener('abort',leave,{once:true});
    return abortable(selected.work,signal).finally(leave);
  }
  clear(){
    for(const job of this.jobs.values())job.controller.abort();
    this.jobs.clear();
  }
}

// Give transport and export priority over offline calibration. Only the
// interrupted pass restarts. Completed passes belong to the shared job.
export class BackgroundPass{
  private busy=false;
  private active?:AbortController;
  private resume?:()=>void;
  pause(busy:boolean){
    this.busy=busy;
    if(busy)this.active?.abort();
    else this.resume?.();
  }
  async run<T>(signal:AbortSignal,render:(signal:AbortSignal)=>Promise<T>):Promise<T>{
    for(;;){
      signal.throwIfAborted();
      if(this.busy){
        try{await abortable(new Promise<void>(resolve=>{this.resume=resolve;}),signal);}
        finally{this.resume=undefined;}
        continue;
      }
      const pass=this.active=new AbortController();
      const cancel=()=>pass.abort();
      signal.addEventListener('abort',cancel,{once:true});
      try{
        const result=await render(pass.signal);
        signal.throwIfAborted();
        if(!pass.signal.aborted)return result;
      }catch(error){
        signal.throwIfAborted();
        if(!pass.signal.aborted)throw error;
      }finally{
        signal.removeEventListener('abort',cancel);
        this.active=undefined;
      }
    }
  }
}
