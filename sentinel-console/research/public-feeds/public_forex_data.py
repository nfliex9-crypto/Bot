"""Independent historical forex research. No account keys or order endpoints."""
import argparse, datetime as dt, json, lzma, math, struct, urllib.request, xml.etree.ElementTree as ET
from pathlib import Path
UTC=dt.timezone.utc
SCALES={"EURUSD":100000,"GBPUSD":100000,"AUDUSD":100000,"USDCAD":100000,"USDCHF":100000,"EURGBP":100000,"USDJPY":1000,"XAUUSD":1000}
REC=struct.Struct(">IIIIIf")
def fetch(url, limit=2_000_000):
    request=urllib.request.Request(url,headers={"User-Agent":"Sentinel research source validation/1.0"})
    with urllib.request.urlopen(request,timeout=12) as res:
        if res.geturl()!=url or res.status!=200: raise ValueError("unexpected response")
        raw=res.read(limit+1)
        if len(raw)>limit: raise ValueError("response too large")
        return raw
def decode(raw,symbol,day):
    if symbol not in SCALES: raise ValueError("unapproved instrument")
    if not raw: return []
    d=lzma.LZMADecompressor()
    data=d.decompress(raw,max_length=1441*REC.size)
    if not d.eof or d.unused_data or len(data)%REC.size or len(data)>1440*REC.size: raise ValueError("invalid decompression")
    prev=-1; bars=[]
    for seconds,o,c,l,h,v in REC.iter_unpack(data):
        if not (0<=seconds<86400 and seconds%60==0 and seconds>prev and 0<l<=min(o,c)<=max(o,c)<=h and math.isfinite(v) and v>=0):
            raise ValueError("invalid candle")
        prev=seconds
        s=SCALES[symbol]
        price=c/s
        plausible=(100<=price<=15000) if symbol=="XAUUSD" else (20<=price<=500) if symbol=="USDJPY" else (0.1<=price<=10)
        if not plausible: raise ValueError("unverified scale")
        bars.append({"minute":(dt.datetime.combine(day,dt.time(),UTC)+dt.timedelta(seconds=seconds)).isoformat(),"open":o/s,"high":h/s,"low":l/s,"close":c/s,"provider_volume":v})
    return bars
def day_data(symbol,day):
    url=f"https://datafeed.dukascopy.com/datafeed/{symbol}/{day.year}/{day.month-1:02d}/{day.day:02d}/BID_candles_min_1.bi5"
    bars=decode(fetch(url),symbol,day)
    gaps=sum((dt.datetime.fromisoformat(y["minute"])-dt.datetime.fromisoformat(x["minute"])).total_seconds()!=60 for x,y in zip(bars,bars[1:]))
    return {"source":"DUKASCOPY_BID","symbol":symbol,"day":day.isoformat(),"status":"HISTORICAL_RESEARCH_READY" if bars else "EMPTY","count":len(bars),"gaps":gaps,"price_type":"BID","execution_enabled":False,"bars":bars}
def ecb():
    url="https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"
    root=ET.fromstring(fetch(url,100000))
    daily=[x for x in root.iter() if "time" in x.attrib]
    if len(daily)!=1: raise ValueError("missing reference day")
    day=dt.date.fromisoformat(daily[0].attrib["time"])
    age=(dt.datetime.now(UTC).date()-day).days
    if not 0<=age<=7: raise ValueError("stale or future")
    rates={x.attrib["currency"]:float(x.attrib["rate"]) for x in daily[0] if x.attrib.get("currency") in {"USD","GBP","JPY","CHF","AUD","CAD"}}
    if set(rates)!={"USD","GBP","JPY","CHF","AUD","CAD"} or not all(math.isfinite(x) and x>0 for x in rates.values()): raise ValueError("invalid rates")
    return {"source":"ECB","status":"DAILY_REFERENCE_ONLY","day":day.isoformat(),"base":"EUR","rates":rates,"execution_enabled":False}
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--date",required=True,type=dt.date.fromisoformat)
    parser.add_argument("--symbols",nargs="+",choices=list(SCALES),default=["EURUSD","GBPUSD","XAUUSD"])
    parser.add_argument("--out",type=Path,required=True)
    a=parser.parse_args()
    if a.date>=dt.datetime.now(UTC).date() or len(set(a.symbols))!=len(a.symbols): parser.error("require past UTC date and distinct symbols")
    a.out.mkdir(parents=True,exist_ok=True)
    summary=[]
    for symbol in a.symbols:
        try:
            r=day_data(symbol,a.date)
            (a.out/f"{symbol}-{a.date}.json").write_text(json.dumps(r,allow_nan=False))
            summary.append({k:v for k,v in r.items() if k!="bars"})
        except Exception as exc:
            summary.append({"symbol":symbol,"source":"DUKASCOPY_BID","status":"UNAVAILABLE","error_type":type(exc).__name__})
    try: summary.append(ecb())
    except Exception as exc: summary.append({"source":"ECB","status":"UNAVAILABLE","error_type":type(exc).__name__})
    (a.out/"summary.json").write_text(json.dumps(summary,indent=2,allow_nan=False))
    print(json.dumps(summary,indent=2,allow_nan=False))
if __name__=="__main__": main()
