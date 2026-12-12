export interface TelegramStatus {
  readonly available:boolean; readonly linked:boolean;
  readonly pending:{readonly confirmationId:string; readonly chatLabel:string; readonly verificationCode:string; readonly expiresAt:number} | null;
}
export interface TelegramLink { readonly url:string; readonly expiresAt:number }
const object=(value:unknown):Record<string,unknown> => {
  if (!value || typeof value!=='object' || Array.isArray(value)) throw new Error('invalid_response');
  return value as Record<string,unknown>;
};
const time=(value:unknown):number => {
  if (typeof value!=='number' || !Number.isSafeInteger(value) || value<0 || value>8_640_000_000_000_000) throw new Error('invalid_response');
  return value;
};
export function parseTelegramStatus(value:unknown):TelegramStatus {
  const data=object(value);
  if (typeof data['linked']!=='boolean' || (data['available']!==undefined && typeof data['available']!=='boolean')) throw new Error('invalid_response');
  let pending:TelegramStatus['pending']=null;
  if (data['pending']!==null) {
    const item=object(data['pending']);
    if (typeof item['confirmationId']!=='string' || !/^[A-Za-z0-9_-]{32}$/.test(item['confirmationId'])
        || typeof item['chatLabel']!=='string' || item['chatLabel'].length>200
        || typeof item['verificationCode']!=='string' || !/^\d{6}$/.test(item['verificationCode'])) throw new Error('invalid_response');
    pending={confirmationId:item['confirmationId'],chatLabel:item['chatLabel'],verificationCode:item['verificationCode'],expiresAt:time(item['expiresAt'])};
  }
  if (data['linked'] && pending) throw new Error('invalid_response');
  return {available:data['available']!==false,linked:data['linked'],pending};
}
export function parseTelegramLink(value:unknown):TelegramLink {
  const data=object(value), url=data['url'];
  if (typeof url!=='string' || !/^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}\?start=[A-Za-z0-9_-]{1,64}$/.test(url)) throw new Error('invalid_response');
  return {url,expiresAt:time(data['expiresAt'])};
}
