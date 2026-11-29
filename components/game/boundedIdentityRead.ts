/** The deadline covers the complete RPC, including client-side auth waits.
 *  Abort the actual fetch as well, so a timed-out read cannot keep occupying
 *  transport resources or become a late request after an auth lock releases.
 */
export async function boundedIdentityRead<T>(
 read:(signal:AbortSignal)=>PromiseLike<T>,ms:number,label:string
):Promise<T>{
 const controller=new AbortController();
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  return await Promise.race([
   Promise.resolve().then(()=>read(controller.signal)),
   new Promise<T>((_,reject)=>{timer=setTimeout(()=>{
    reject(new Error(label+' не завершилась за '+Math.round(ms/1000)+' с. Ответ не получен; проверьте соединение.'));
    controller.abort();
   },ms)})
  ]);
 }finally{
  if(timer!==undefined)clearTimeout(timer);
 }
}
