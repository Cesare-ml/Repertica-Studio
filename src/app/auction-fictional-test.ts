export interface FictionalTestCandidate {
  auctionId:string; tenantId:string; version:number; state:string; test:boolean;
  artworkReferenceBound:boolean|null; fictionalTestDeclared:boolean|null;
}

/** Old servers return unknown fields; the declaration stays hidden until confirmed supported. */
export function canDeclareFictionalTest(auction:FictionalTestCandidate|null, tenantId:string|null,
  canPublish:boolean, testCapability:boolean|null):boolean {
  return !!auction && canPublish && testCapability===true && tenantId===auction.tenantId && auction.test
    && auction.artworkReferenceBound===false && auction.fictionalTestDeclared===false
    && (auction.state==='upcoming' || auction.state==='live');
}

export function fictionalTestRequest(version:number):{expectedVersion:number;confirmedFictional:true} {
  if (!Number.isSafeInteger(version) || version<0) throw new Error('invalid_response');
  return {expectedVersion:version,confirmedFictional:true};
}
