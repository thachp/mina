// Non-sensitive browser preferences. The selected ID is tab-local and is
// intersected with the server's current list on every page load.
export const carePreferencesJs=`
const prefs={
  units(){try{return localStorage.getItem("mina.units")||localStorage.getItem("mina.dashboard.units")||"us";}catch{return "us";}},
  saveUnits(value){try{localStorage.setItem("mina.units",value==="metric"?"metric":"us");}catch{}},
  profile(){try{return sessionStorage.getItem("mina.activeProfile");}catch{return null;}},
  saveProfile(value){try{if(value)sessionStorage.setItem("mina.activeProfile",value);else sessionStorage.removeItem("mina.activeProfile");}catch{}}
};
const milliLitersPerFluidOunce=29.5735295625, kilosPerPound=.45359237;
const weightToKg=(v,u)=>u==="kg"?v:u==="oz"?v/16*kilosPerPound:v*kilosPerPound;
const weightFromKg=(v,u)=>u==="kg"?v:u==="oz"?v/kilosPerPound*16:v/kilosPerPound;
const lengthIn=(v,u)=>u==="cm"?v/2.54:v;
const lengthDisplay=(v,u,target)=>target==="cm"?lengthIn(v,u)*2.54:lengthIn(v,u);
const lengthText=(v,u,preference)=>{const target=preference==="metric"?"cm":"in";return displayAmount(lengthDisplay(v,u,target))+" "+target;};
const lengthSourceText=s=>s==="clinic"?"Clinic":s==="home"?"Home":"Source not recorded";
const careNumber=new Intl.NumberFormat(undefined,{maximumFractionDigits:2});
const displayAmount=n=>n>0&&n<.01?"<0.01":careNumber.format(n);
const milkText=(v,u)=>u==="metric"?displayAmount(v)+" mL":displayAmount(v/milliLitersPerFluidOunce)+" fl oz";
const weightText=(v,source,u)=>{
  const target=u==="metric"?"kg":"lb";
  return displayAmount(weightFromKg(weightToKg(v,source),target))+" "+target;
};
`;
