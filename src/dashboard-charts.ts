export const chartMarkup=`<section class="panel chart-panel" aria-labelledby="chart-title">
  <div class="chart-head"><div><h2 id="chart-title">Care trends</h2><p id="chart-range">Last 7 days</p></div>
    <div class="chart-choices" role="group" aria-label="Chart type">
      <button type="button" data-chart="milk" aria-pressed="true">Milk</button>
      <button type="button" data-chart="diapers" aria-pressed="false">Diapers</button>
      <button type="button" data-chart="sleep" aria-pressed="false">Sleep</button>
      <button type="button" data-chart="weight" aria-pressed="false">Weight</button>
      <button type="button" data-chart="length" aria-pressed="false">Length</button>
    </div>
  </div><ul id="chart-key" class="chart-key" aria-label="Chart legend"></ul>
  <div id="chart-plot"></div><p id="chart-note" class="note"></p>
</section>`;

export const chartCss=`
.chart-panel{margin-bottom:.85rem}.chart-head{display:flex;justify-content:space-between;align-items:start;gap:.5rem 1rem;flex-wrap:wrap}.chart-head h2{margin:0}.chart-head p{color:var(--muted);font-size:.84rem;margin:.18rem 0 .55rem}.chart-choices{display:flex;flex-wrap:wrap;gap:.25rem;border:1px solid var(--line);border-radius:.65rem;padding:.18rem;background:#f3f5ef}.chart-choices button{font-size:.82rem;min-height:2.35rem;padding:.35rem .6rem;color:var(--green-dark);background:transparent}.chart-choices button:hover{background:#edf2e9}.chart-choices button[aria-pressed=true]{background:var(--green);color:white}.chart-key{display:flex;flex-wrap:wrap;gap:.25rem .8rem;padding:0;margin:.4rem 0;color:var(--muted);font-size:.79rem;list-style:none}.chart-key li{display:flex;align-items:center;gap:.33rem}.chart-swatch{display:inline-block;width:.78rem;height:.78rem;border-radius:.16rem;background:#337052}.chart-swatch.alt{background:#9d7e54}.chart-swatch.estimate{background:repeating-linear-gradient(135deg,#7b638b,#7b638b 2px,#e8deec 2px,#e8deec 4px)}.chart-swatch.clinic{background:#337052}.chart-swatch.home{background:#9d7e54;transform:rotate(45deg)}.chart-swatch.unspecified{background:#fffdfa;border:1.5px solid #755381;border-radius:50%}.chart-swatch.zero{background:transparent;border:2px solid #337052;border-radius:50%;width:.57rem;height:.57rem}#chart-plot{min-height:11rem;display:grid;align-items:center}.chart-empty{margin:1rem 0;padding:1rem;color:var(--muted);background:#f4f6ef;border-radius:.6rem;text-align:center}#chart-plot svg{width:100%;height:auto;display:block;overflow:visible}#chart-plot text{font:11px system-ui,sans-serif;fill:#496052}#chart-plot .grid-line{stroke:#d3dfd4;stroke-width:1}#chart-plot .bar-main{fill:#337052}#chart-plot .bar-alt{fill:#9d7e54}#chart-plot .bar-est{fill:url(#care-chart-est)}#chart-plot .chart-zero{fill:#fffdfa;stroke:#337052;stroke-width:2}#chart-plot .weight-line{fill:none;stroke:#337052;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}#chart-plot .weight-dot{fill:#337052;stroke:#fffdfa;stroke-width:1.5}#chart-plot .home-dot{fill:#9d7e54;stroke:#fffdfa;stroke-width:1.5}#chart-plot .unspecified-dot{fill:#fffdfa;stroke:#755381;stroke-width:1.7}.chart-panel .note{margin-top:.55rem!important}
`;

export const chartJs=`
function makeCareChart({plot,range,note,legend,buttons,unit}){
  let dataset=null,mode="milk",lastWidth=0;
  const ns="http://www.w3.org/2000/svg";
  const svg=(tag,attrs={},text)=>{const x=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))x.setAttribute(k,String(v));if(text!==undefined)x.textContent=text;return x;};
  const readable=new Intl.DateTimeFormat(undefined,{timeZone:"UTC",month:"short",day:"numeric"});
  const labelDate=d=>readable.format(new Date(d+"T00:00:00Z"));
  const dec=(v,digits=1)=>new Intl.NumberFormat(undefined,{maximumFractionDigits:digits}).format(v);
  const setupLegend=values=>legend.replaceChildren(...values.map(([label,c])=>{const li=document.createElement("li"),s=document.createElement("span");s.className="chart-swatch "+c;s.setAttribute("aria-hidden","true");li.append(s,label);return li;}));
  const showEmpty=(message)=>{const p=document.createElement("p");p.className="chart-empty";p.textContent=message;plot.replaceChildren(p);};
  const width=()=>Math.max(260,Math.round(plot.getBoundingClientRect().width||320));
  const emptyNotes={
    milk:"Days without a recorded amount have no bar. A circle at the baseline means a known zero.",
    diapers:"A diaper marked both appears in each category, so the two bars can add up to more than the number of changes.",
    sleep:"Estimated portions are striped. No wake-up time means no duration is counted. Recorded and estimated minutes never overlap.",
    weight:"Each dot is a recorded measurement, not a prediction. The line connects only the measurements shown.",
    length:"Each point is a recorded measurement. Clinic, home, and unspecified sources use different markers; the chart does not calculate percentiles.",
  };
  function canvas(w,height,title,description){
    const root=svg("svg",{viewBox:"0 0 "+w+" "+height,role:"img","aria-labelledby":"care-plot-title care-plot-description"});
    root.append(svg("title",{id:"care-plot-title"},title),svg("desc",{id:"care-plot-description"},description));
    const defs=svg("defs"),pat=svg("pattern",{id:"care-chart-est",width:6,height:6,patternUnits:"userSpaceOnUse",patternTransform:"rotate(45)"});
    pat.append(svg("rect",{width:6,height:6,fill:"#e8deec"}),svg("line",{x1:0,y1:0,x2:0,y2:6,stroke:"#755381","stroke-width":3}));defs.append(pat);root.append(defs);
    return root;
  }
  function axes(root,{left,right,top,bottom,min,max},fmt){
    for(const t of [0,.5,1]){
      const y=bottom-t*(bottom-top);
      root.append(svg("line",{x1:left,x2:right,y1:y,y2:y,class:"grid-line"}),svg("text",{x:left-6,y:y+4,"text-anchor":"end"},fmt(min+(max-min)*t)));
    }
  }
  function growthPlot(b,w,isLength){
    const metric=unit()==="metric",u=isLength?(metric?"cm":"in"):(metric?"kg":"lb");
    const time=new Intl.DateTimeFormat(undefined,{timeZone:b.timezone,month:"short",day:"numeric"});
    const points=(isLength?b.lengths:b.weights).map(x=>({at:Date.parse(x.at),v:isLength?lengthDisplay(x.value,x.unit,u):weightFromKg(weightToKg(x.value,x.unit),u),source:x.source})).sort((a,c)=>a.at-c.at);
    setupLegend(isLength?[["Clinic","clinic"],["Home","home"],["Source not recorded","unspecified"]]:[["Recorded weight","main"]]);
    if(!points.length){showEmpty(isLength?"No length measurements in the last 180 days.":"No weight measurements in the last 30 days.");return;}
    const height=200,left=48,right=w-15,top=16,bottom=161;
    const values=points.map(p=>p.v),minV=Math.min(...values),maxV=Math.max(...values),pad=Math.max((maxV-minV)*.15,metric?.08:.15);
    const min=Math.max(0,minV-pad),max=maxV+pad,first=points[0].at,last=points.at(-1).at;
    const x=t=>first===last?(left+right)/2:left+(right-left)*(t-first)/(last-first);
    const y=v=>bottom-(bottom-top)*(v-min)/(max-min);
    const caption=p=>time.format(p.at)+": "+dec(p.v,2)+" "+u+(isLength?", "+lengthSourceText(p.source):"");
    const root=canvas(w,height,isLength?"Recorded length measurements":"Recorded weight trend",points.map(caption).join("; "));
    axes(root,{left,right,top,bottom,min,max},v=>dec(v,2));
    const coord=points.map(p=>[x(p.at),y(p.v)]);
    if(!isLength&&coord.length>1)root.append(svg("polyline",{points:coord.map(c=>c.join(",")).join(" "),class:"weight-line"}));
    coord.forEach(([cx,cy],i)=>{
      const p=points[i],home=isLength&&p.source==="home",unknown=isLength&&!home&&p.source!=="clinic";
      const c=home?svg("rect",{x:cx-3.7,y:cy-3.7,width:7.4,height:7.4,transform:"rotate(45 "+cx+" "+cy+")",class:"home-dot"}):svg("circle",{cx,cy,r:4.5,class:unknown?"unspecified-dot":"weight-dot"});
      c.append(svg("title",{},caption(p)));root.append(c);
    });
    root.append(svg("text",{x:first===last?x(first):left,y:bottom+20,"text-anchor":first===last?"middle":"start"},time.format(first)));
    if(first!==last)root.append(svg("text",{x:right,y:bottom+20,"text-anchor":"end"},time.format(last)));
    root.append(svg("text",{x:left,y:10},u));plot.replaceChildren(root);
  }
  function bars(b,w){
    const metric=unit()==="metric",milkScale=metric?1:milliLitersPerFluidOunce;
    const grouped=mode==="diapers";
    const daily=b.days.map(d=>{
      if(mode==="milk")return {date:d.date,a:d.measuredMl/milkScale,b:d.estimatedMl/milkScale,present:d.measured+d.estimated>0};
      if(grouped)return {date:d.date,a:d.wet,b:d.soiled,present:d.diapers>0};
      return {date:d.date,a:d.sleepMinutes,b:d.estimatedSleepMinutes,present:d.sleepMinutes>0||d.estimatedSleepMinutes>0||d.completedSleep>0};
    });
    const names=grouped?["Wet","Soiled"]:mode==="milk"?["Measured","Estimated"]:["Recorded","Estimated"];
    const unitLabel=mode==="milk"?(metric?"mL":"fl oz"):grouped?"changes":"min";
    const title=mode==="milk"?"Milk drank over the last seven days":grouped?"Diaper changes over the last seven days":"Logged sleep over the last seven days";
    setupLegend([[names[0],"main"],[names[1],grouped?"alt":"estimate"],...(!grouped?[["Known zero","zero"]]:[])]);
    if(!daily.some(d=>d.present)){showEmpty(mode==="milk"?"No milk amounts were recorded in this period.":grouped?"No diaper changes were recorded in this period.":"No completed sleep durations were recorded in this period.");return;}
    const fmt=v=>dec(v,mode==="milk"&&!metric?2:0);
    const describe=d=>labelDate(d.date)+": "+(d.present?names[0]+" "+fmt(d.a)+", "+names[1]+" "+fmt(d.b)+" "+unitLabel:"not recorded");
    const maxPoint=Math.max(...daily.map(d=>grouped?Math.max(d.a,d.b):d.a+d.b));
    const step=mode==="milk"?(metric?50:1):grouped?1:30;
    const nice=Math.max(step*2,Math.ceil(maxPoint/(step*2))*step*2);
    const height=202,left=45,right=w-10,top=19,bottom=159,slot=(right-left)/daily.length;
    const y=v=>bottom-(bottom-top)*v/nice;
    const root=canvas(w,height,title,daily.map(describe).join("; "));
    axes(root,{left,right,top,bottom,min:0,max:nice},fmt);
    root.append(svg("text",{x:left,y:11},unitLabel));
    daily.forEach((d,i)=>{
      const cx=left+slot*(i+.5),bw=Math.min(28,slot*.54);
      const group=svg("g");group.append(svg("title",{},describe(d)));
      const bar=(offset,width,lower,value,klass)=>{if(value>0)group.append(svg("rect",{x:cx+offset,y:y(lower+value),width,height:y(lower)-y(lower+value),rx:2,class:klass}));};
      if(d.present){
        if(grouped){bar(-bw/2,bw*.47,0,d.a,"bar-main");bar(bw*.03,bw*.47,0,d.b,"bar-alt");}
        else{bar(-bw/2,bw,0,d.a,"bar-main");bar(-bw/2,bw,d.a,d.b,"bar-est");if(d.a+d.b===0)group.append(svg("circle",{cx,cy:bottom,r:3,class:"chart-zero"}));}
      }
      const label=labelDate(d.date);
      if(w>=450||i%2===0||i===daily.length-1)group.append(svg("text",{x:cx,y:bottom+19,"text-anchor":"middle"},label));
      root.append(group);
    });
    plot.replaceChildren(root);
  }
  function draw(){
    if(!dataset)return;
    const w=width();lastWidth=w;
    range.textContent=mode==="length"?"Last 180 days":mode==="weight"?"Last 30 days":"Last 7 days";
    note.textContent=emptyNotes[mode];
    if(mode==="weight"||mode==="length")growthPlot(dataset,w,mode==="length");else bars(dataset,w);
  }
  for(const b of buttons)b.addEventListener("click",()=>{mode=b.dataset.chart;for(const other of buttons)other.setAttribute("aria-pressed",String(other===b));draw();});
  const ro=new ResizeObserver(()=>{if(dataset&&width()!==lastWidth)draw();});ro.observe(plot);
  return {set(data){dataset=data;draw();}};
}
`;
