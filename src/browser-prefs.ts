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
const careNumber=new Intl.NumberFormat(undefined,{maximumFractionDigits:2});
const displayAmount=n=>n>0&&n<.01?"<0.01":careNumber.format(n);
const milkText=(v,u)=>u==="metric"?displayAmount(v)+" mL":displayAmount(v/milliLitersPerFluidOunce)+" fl oz";
const weightText=(v,source,u)=>{
  const target=u==="metric"?"kg":"lb";
  return displayAmount(weightFromKg(weightToKg(v,source),target))+" "+target;
};
`;
