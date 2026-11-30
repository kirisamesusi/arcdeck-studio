// Pure in-memory planner/transaction tests. Never accesses Windows devices.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Web.Script.Serialization;

public static class HelperTests {
    static readonly JavaScriptSerializer json=new JavaScriptSerializer();
    static T Copy<T>(T value){return json.Deserialize<T>(json.Serialize(value));}
    static void Check(bool condition,string message){if(!condition)throw new Exception("SELF TEST: "+message);}
    static Request Fixture(int role) {
        var r=new Request {role=role,serial="E6614C311B774631",managementPort="COM35",inventory=new Inventory()};
        string parent="USB\\VID_AFF1&PID_"+(role==1?"52A5":"52A6")+"\\"+r.serial;
        int k=0;foreach(var mi in new[]{"00","02","04"}) {
            var number="COM"+(34+k++);
            r.inventory.ports.Add(new Port {id=parent.Substring(0,parent.LastIndexOf('\\'))+"&MI_"+mi+"\\7&TEST&0&"+mi,parent=parent,port=number,present=true,label="USB Serial Device ("+number+")"});
        }
        r.inventory.reserved=new[]{34,35,36};r.inventory.live=new[]{34,35,36};return r;
    }
    sealed class Fake : IPortSystem {
        public Inventory data;public List<string> events=new List<string>();public int failWrite,writeCount,keepLive;public bool busy,failEnable,failDisable,failClaim,stayOffline;
        public Fake(Inventory i){data=Copy(i);}
        public Inventory Scan(){return Copy(data);}
        public void Probe(Port p){events.Add("probe");if(busy)throw new Exception("busy");}
        public void Disable(Port p){events.Add("disable");var row=data.ports.Single(x=>x.id==p.id);row.disabled=true;int n=Planner.Number(row.port);if(n!=keepLive)data.live=data.live.Where(x=>x!=n).ToArray();if(failDisable){failDisable=false;throw new Exception("partial disable failure");}}
        public void Enable(Port p){events.Add("enable");var row=data.ports.Single(x=>x.id==p.id);row.disabled=false;int n=Planner.Number(row.port);if(!stayOffline && !data.live.Contains(n))data.live=data.live.Concat(new[]{n}).ToArray();if(failEnable)throw new Exception("restart required");}
        public void Write(Port p,string number,string friendly){events.Add("write");var row=data.ports.Single(x=>x.id==p.id);row.port=number;row.friendly=friendly;if(++writeCount==failWrite)throw new Exception("partial write failure");}
        public void Claim(int n){events.Add("claim");if(failClaim){failClaim=false;throw new Exception("racing reservation");}if(data.reserved.Contains(n))throw new Exception("claimed");data.reserved=data.reserved.Concat(new[]{n}).ToArray();}
        public void Release(int n){events.Add("release");data.reserved=data.reserved.Where(x=>x!=n).ToArray();}
    }
    static Request NfcFixture() {
        var r=Fixture(1);r.includeNfc=true;
        string parent="USB\\VID_AFF1&PID_52A5\\"+r.serial;
        r.inventory.ports.Add(new Port {id=parent.Substring(0,parent.LastIndexOf('\\'))+"&MI_09\\7&TEST&0&09",parent=parent,port="COM37",present=true,label="USB Serial Device (COM37)"});
        r.inventory.ports.Add(new Port {id=@"ACPI\PNP0501\0",parent="ROOT",port="COM1",label="Communications Port (COM1)",present=true});
        r.inventory.reserved=new[]{1,34,35,36,37};r.inventory.live=r.inventory.reserved;
        return r;
    }
    static byte[] Reply(byte cmd,byte seq,byte status,byte[] payload) {
        var f=new List<byte>{(byte)'C',(byte)'V',1,(byte)(cmd|0x80),seq,(byte)(payload.Length+1),(byte)((payload.Length+1)>>8),status};
        f.AddRange(payload);var a=f.ToArray();ushort crc=ReaderProbe.Crc16(a,2,a.Length-2);
        f.Add((byte)crc);f.Add((byte)(crc>>8));return f.ToArray();
    }
    public static void Run() {
        // No serial hardware in the self-test: the elevated reader check is mocked
        // as "ready" unless a test injects its own probe.
        var realCheck=Transaction.ReaderCheck;
        Transaction.ReaderCheck=(port,serial)=>null;
        try {RunAll();} finally {Transaction.ReaderCheck=realCheck;}
    }
    static void RunAll() {
        {
            // Reader unplugged while the UAC prompt was open: abort before any
            // interface is stopped or COM1/COM2 is touched.
            var r=NfcFixture();var fake=new Fake(r.inventory);
            string askedPort=null,askedSerial=null,message=null;
            try{Transaction.Run(r,fake,v=>Check(false,"journal before reader check"),(port,serial)=>{askedPort=port;askedSerial=serial;return "读卡器模块已断开或未就绪";});}
            catch(Exception e){message=e.Message;}
            Check(message!=null && message.Contains("读卡器"),"unplugged reader aborts migration");
            Check(askedPort=="COM35" && askedSerial==r.serial,"reader check uses the reviewed management port and serial");
            Check(fake.events.Count==0 && Planner.Fingerprint(fake.Scan())==Planner.Fingerprint(r.inventory),"unplugged reader: zero mutations, COM1 kept");
            fake=new Fake(r.inventory);message=null;
            try{Transaction.Run(r,fake,v=>{},(port,serial)=>{throw new Exception("port gone");});}catch(Exception e){message=e.Message;}
            Check(message!=null && fake.events.Count==0,"throwing reader probe aborts migration");
            fake=new Fake(r.inventory);
            Check(Transaction.Run(r,fake,v=>{},(port,serial)=>null).ok && fake.data.ports.Single(p=>p.id==@"ACPI\PNP0501\0").port!="COM1","ready reader migrates COM1");
            var plain=Fixture(1);bool asked=false;
            Check(Transaction.Run(plain,new Fake(plain.inventory),v=>{},(port,serial)=>{asked=true;return "x";}).ok && !asked,"includeNfc=false never probes the reader");
        }
        {
            // Wire format of the elevated probe matches io/device_io.cpp.
            var frame=ReaderProbe.Frame(21,2);
            Check(frame.Length==9 && frame[0]=='C' && frame[1]=='V' && frame[3]==21 && frame[4]==2 && (frame[7]|(frame[8]<<8))==ReaderProbe.Crc16(frame,2,5),"request frame layout");
            Check(ReaderProbe.Crc16(System.Text.Encoding.ASCII.GetBytes("123456789"),0,9)==0x29B1,"CRC16-CCITT FALSE check value");
            var status=new byte[36];status[0]=2;
            var data=new List<byte>{0x00,(byte)'C'};data.AddRange(Reply(21,1,0,status));data.AddRange(Reply(21,2,0,status));
            var parsed=ReaderProbe.Parse(data,21,2);
            Check(parsed!=null && parsed.Length==36 && parsed[0]==2,"reply parsed past noise and stale sequence");
            Check(ReaderProbe.Parse(new List<byte>(Reply(21,2,0,status).Take(20)),21,2)==null,"incomplete reply waits");
            var corrupt=Reply(21,2,0,status);corrupt[10]^=1;
            Check(ReaderProbe.Parse(new List<byte>(corrupt),21,2)==null,"bad CRC rejected");
            bool threw=false;try{ReaderProbe.Parse(new List<byte>(Reply(21,2,1,new byte[0])),21,2);}catch{threw=true;}
            Check(threw,"device error status reported");
            var info=System.Text.Encoding.UTF8.GetBytes("{\"serial\":\"E6614C311B774631\",\"product\":\"ArcDeck Curva Zero\"}");
            Check(ReaderProbe.Evaluate("E6614C311B774631",info,status)==null,"ready reader accepted");
            Check(ReaderProbe.Evaluate("E6614C311B774632",info,status)!=null,"other board refused");
            foreach(byte module in new byte[]{0,1,3}) {status[0]=module;Check(ReaderProbe.Evaluate("E6614C311B774631",info,status)!=null,"non-ready module refused");}
            Check(ReaderProbe.Evaluate("E6614C311B774631",info,new byte[35])!=null,"short status refused");
        }
        {
            // Registry written but the device stays offline: not a success.
            var r=Fixture(1);var fake=new Fake(r.inventory){stayOffline=true};var result=Transaction.Run(r,fake,v=>{});
            Check(!result.ok && result.portsWritten && result.restartRequired && !result.rollbackComplete,"offline after enable is not reported as done");
            Check(result.error.Contains("端口号已写入") && result.message.Contains("重启电脑"),"offline after enable explains reboot");
            Check(fake.data.ports.Single(p=>p.id==r.inventory.ports[0].id).port=="COM3","offline after enable keeps the written numbers");
        }
        foreach(int role in new[]{1,2}) {
            var r=Fixture(role);var p=Planner.Build(r);
            Check(p.touch=="COM"+(role==1?3:4) && p.lighting=="COM"+(role==1?21:22),"role destinations");
            Check(p.management=="COM35","keep high management");
            var fake=new Fake(r.inventory);bool saved=false;var result=Transaction.Run(r,fake,value=>saved=true);
            Check(result.ok&&saved,"transaction success");
            Check(fake.events.LastIndexOf("disable")<fake.events.IndexOf("write"),"stop all before assigning");
            var repeat=Copy(r);repeat.inventory=fake.Scan();repeat.managementPort=p.management;
            Check(!Planner.Build(repeat).needsAdmin,"idempotence");
        }
        {
            var r=Fixture(1);
            r.inventory.ports.Add(new Port {id="OLD3",parent="ROOT",port="COM3",label="Other (COM3)",present=true});
            r.inventory.ports.Add(new Port {id="OLD21",parent="ROOT",port="COM21",label="Offline (COM21)",present=false});
            r.inventory.ports.Add(new Port {id="OTHERPLAYER",parent="ROOT",port="COM4",label="2P",present=true});
            r.inventory.reserved=r.inventory.reserved.Concat(new[]{3,4,21,30,31}).ToArray();r.inventory.live=r.inventory.live.Concat(new[]{3,4}).ToArray();
            var p=Planner.Build(r);Check(p.changes.Where(c=>c.kind=="conflict").Count()==2,"present and phantom conflicts");
            Check(p.changes.Where(c=>c.kind=="conflict").All(c=>Planner.Number(c.to)>=32),"skip reserved high numbers");
            Check(p.changes.All(c=>c.id!="OTHERPLAYER"),"other player retained");
            var f=new Fake(r.inventory);Check(Transaction.Run(r,f,v=>{}).ok,"conflict transaction");
            Check(f.data.ports.Select(p2=>p2.port).Distinct().Count()==f.data.ports.Count,"no duplicate final assignments");
        }
        {
            var r=Fixture(1);r.inventory.ports[1].port="COM4";r.managementPort="COM4";
            Check(Planner.Number(Planner.Build(r).management)>=30,"management vacates reserved slots of either player");
        }
        {
            var r=Fixture(1);r.inventory.ports[0].port="COM21";r.inventory.ports[2].port="COM3";
            r.inventory.reserved=new[]{3,21,35};r.inventory.live=r.inventory.reserved;
            Check(Transaction.Run(r,new Fake(r.inventory),v=>{}).ok,"touch and lighting swap");
        }
        {
            var r=Fixture(1);r.inventory.reserved=r.inventory.reserved.Concat(new[]{3}).ToArray();
            Check(Planner.Build(r).stale.Contains(3),"stale reservation found");
            Check(Transaction.Run(r,new Fake(r.inventory),v=>{}).ok,"stale reservation reclaimed");
            r.inventory.live=r.inventory.live.Concat(new[]{3}).ToArray();bool refused=false;
            try{Planner.Build(r);}catch{refused=true;}Check(refused,"unknown live driver refused");
        }
        for(int failure=1;failure<=3;failure++) {
            var r=Fixture(1);var fake=new Fake(r.inventory){failWrite=failure};
            var result=Transaction.Run(r,fake,v=>{});
            Check(!result.ok&&result.rollbackComplete,"partial failure rollback");
            Check(Planner.Fingerprint(fake.Scan())==Planner.Fingerprint(r.inventory),"restore full original assignment and reservations");
        }
        foreach(var fail in new[]{"disable","claim"}) {
            var r=Fixture(1);var fake=new Fake(r.inventory){failDisable=fail=="disable",failClaim=fail=="claim"};
            var result=Transaction.Run(r,fake,v=>{});
            Check(!result.ok && result.rollbackComplete,"disable/reservation failure reported");
            Check(Planner.Fingerprint(fake.Scan())==Planner.Fingerprint(r.inventory),"disable/reservation failure restores state");
        }
        {
            var r=Fixture(1);var fake=new Fake(r.inventory){busy=true};bool refused=false;
            try{Transaction.Run(r,fake,v=>{});}catch{refused=true;}
            Check(refused && fake.events.All(e=>e=="probe"),"busy device no mutation");
            fake=new Fake(r.inventory);fake.data.reserved=new[]{1,34,35,36};refused=false;
            try{Transaction.Run(r,fake,v=>{});}catch{refused=true;}Check(refused && fake.events.Count==0,"state changed after elevation");
        }
        {
            var r=Fixture(1);var fake=new Fake(r.inventory){failEnable=true};var result=Transaction.Run(r,fake,v=>{});
            Check(!result.ok && result.portsWritten && result.restartRequired && result.error.Contains("端口号已写入"),"restart failure disclosed, not reported as done");
            r.serial="E6614C311B774632";bool refused=false;try{Planner.Build(r);}catch{refused=true;}Check(refused,"wrong board serial refused");
        }
        {
            var r=Fixture(1);
            var touch=new Port {id=@"USB\VID_0416&PID_1100&MI_01\7&TEST&0&0001",
                parent=@"USB\VID_0416&PID_1100\6&TEST&0&1",port="COM43",present=true,label="PRIME Touch"};
            r.inventory.ports.Add(touch);
            r.inventory.ports.Add(new Port {id="OCCUPIED",parent="ROOT",port="COM4",present=true});
            r.inventory.reserved=r.inventory.reserved.Concat(new[]{4,43}).ToArray();
            r.inventory.live=r.inventory.reserved;
            r.serial=null;r.managementPort=null;
            r.primeId=touch.id;r.primePort=touch.port;r.role=2;
            var plan=Planner.Build(r);
            Check(plan.touch=="COM4" && plan.management==null && plan.lighting==null,"PRIME touch-only assigns touch");
            Check(plan.changes.Count==2 && plan.changes.Any(c=>c.id=="OCCUPIED" && Planner.Number(c.to)>=30),"PRIME moves only the target conflict");
            var fake=new Fake(r.inventory);
            Check(Transaction.Run(r,fake,v=>{}).ok && fake.data.ports.Single(p=>p.id==touch.id).port=="COM4","PRIME touch-only transaction success");
            r.primePort="COM42";
            bool refused=false;try{Planner.Build(r);}catch{refused=true;}Check(refused,"PRIME stale serial port refused");
            r.primeId=r.inventory.ports[0].id;r.primePort=r.inventory.ports[0].port;
            refused=false;try{Planner.Build(r);}catch{refused=true;}Check(refused,"PRIME request cannot select Curva");
        }
        foreach(int role in new[]{1,2}) {
            var r=Fixture(role);
            var touch=new Port {id=@"USB\VID_0416&PID_1100&MI_01\7&COMBO&0&0001",
                parent=@"USB\VID_0416&PID_1100\6&COMBO&0&1",port="COM43",present=true,label="PRIME Touch"};
            // Place RP2040 MI_00 on target touch COM and manager on low COM to verify full conflict eviction + combo assignment.
            r.inventory.ports[0].port=role==1?"COM3":"COM4";
            r.inventory.ports[1].port="COM8";r.managementPort="COM8";
            r.inventory.ports.Add(touch);
            r.inventory.ports.Add(new Port {id="LIGHT_CONFLICT",parent="ROOT",port=role==1?"COM21":"COM22",present=true});
            r.inventory.reserved=new[]{role==1?3:4,8,36,43,role==1?21:22};
            r.inventory.live=r.inventory.reserved;
            r.primeId=touch.id;r.primePort=touch.port;
            var plan=Planner.Build(r);
            Check(plan.touch==(role==1?"COM3":"COM4") && plan.lighting==(role==1?"COM21":"COM22") && Planner.Number(plan.management)>=30,"PRIME combo targets");
            Check(plan.changes.Any(c=>c.id==r.inventory.ports[0].id && c.kind=="conflict" && Planner.Number(c.to)>=30),"PRIME combo evicts RP2040 MI_00 from touch slot");
            Check(plan.changes.Any(c=>c.id=="LIGHT_CONFLICT" && c.kind=="conflict" && Planner.Number(c.to)>=30),"PRIME combo evicts lighting conflict");
            var fake=new Fake(r.inventory);
            Check(Transaction.Run(r,fake,v=>{}).ok,"PRIME combo transaction success");
            Check(fake.data.ports.Single(p=>p.id==touch.id).port==plan.touch,"PRIME combo touch assigned");
            Check(fake.data.ports.Single(p=>p.id==r.inventory.ports[2].id).port==plan.lighting,"PRIME combo lighting assigned");
            Check(fake.data.ports.Single(p=>p.id==r.inventory.ports[1].id).port==plan.management,"PRIME combo management assigned");
            Check(fake.data.ports.Select(p=>p.port).Distinct().Count()==fake.data.ports.Count,"PRIME combo no duplicate ports");
            var repeat=Copy(r);repeat.inventory=fake.Scan();repeat.primePort=plan.touch;repeat.managementPort=plan.management;
            Check(!Planner.Build(repeat).needsAdmin,"PRIME combo idempotence");
        }
        {
            // Disabled non-conflicting MI_00 does not block PRIME combo; live mapping behind a disabled port is refused.
            var r=Fixture(1);
            var touch=new Port {id=@"USB\VID_0416&PID_1100&MI_01\7&COMBO2&0&0001",
                parent=@"USB\VID_0416&PID_1100\6&COMBO2&0&1",port="COM43",present=true,label="PRIME Touch"};
            r.inventory.ports[0].disabled=true;
            r.inventory.ports.Add(touch);
            r.inventory.reserved=new[]{34,35,36,43};r.inventory.live=new[]{35,36,43};
            r.primeId=touch.id;r.primePort=touch.port;
            Check(Planner.Build(r).touch=="COM3","PRIME combo allows disabled non-conflicting MI_00");
            r.inventory.ports.Add(new Port {id="DISABLED_OWNER",parent="ROOT",port="COM3",present=true,disabled=true});
            r.inventory.live=r.inventory.live.Concat(new[]{3}).ToArray();
            bool refused=false;try{Planner.Build(r);}catch{refused=true;}
            Check(refused,"live target behind disabled port refused");
        }
        {
            // Post-disable live occupant aborts with zero registry writes and re-enables disabled ports.
            var r=Fixture(1);
            r.inventory.ports.Add(new Port {id="OLD3",parent="ROOT",port="COM3",label="Other (COM3)",present=true});
            r.inventory.reserved=r.inventory.reserved.Concat(new[]{3}).ToArray();
            r.inventory.live=r.inventory.live.Concat(new[]{3}).ToArray();
            var fake=new Fake(r.inventory){keepLive=3};
            var result=Transaction.Run(r,fake,v=>{});
            Check(!result.ok && result.rollbackComplete,"post-disable live occupant aborted cleanly");
            Check(!fake.events.Contains("write") && !fake.events.Contains("release") && !fake.events.Contains("claim"),"post-disable live occupant does zero writes");
            Check(fake.data.ports.All(p=>!p.disabled) && Planner.Fingerprint(fake.Scan())==Planner.Fingerprint(r.inventory),"post-disable live occupant re-enabled all ports");
        }
        foreach(int role in new[]{1,2}) {
            // 4-CDC firmware enumerates MI_09; when includeNfc=false it is untouched even if disabled or on COM1/COM2.
            var r=Fixture(role);
            string parent="USB\\VID_AFF1&PID_"+(role==1?"52A5":"52A6")+"\\"+r.serial;
            var nfcPort=new Port {
                id=parent.Substring(0,parent.LastIndexOf('\\'))+"&MI_09\\7&TEST&0&09",
                parent=parent,
                port="COM37",
                present=true,
                disabled=true,
                label="USB Serial Device (COM37)"
            };
            r.inventory.ports.Add(nfcPort);
            r.inventory.reserved=r.inventory.reserved.Concat(new[]{37}).ToArray();
            r.inventory.live=r.inventory.live.Concat(new[]{37}).ToArray();
            var noNfcPlan=Planner.Build(r);
            Check(noNfcPlan.nfc==null,"includeNfc=false leaves plan.nfc null");
            Check(!noNfcPlan.changes.Any(c=>c.id==nfcPort.id),"includeNfc=false does not touch MI_09");
            Check(Planner.Build(r).changes.All(c=>c.kind!="nfc"),"no nfc change when includeNfc=false");

            // Enabling includeNfc refuses a disabled MI_09, and succeeds once MI_09 is enabled.
            r.includeNfc=true;
            bool refused=false;try{Planner.Build(r);}catch{refused=true;}
            Check(refused,"includeNfc=true refuses disabled MI_09");
            nfcPort.disabled=false;

            // Occupied COM1/COM2 (e.g. motherboard ACPI\PNP0501) migrates to COM30+ while MI_09 claims COM1/COM2.
            string targetNfc=role==1?"COM1":"COM2";
            r.inventory.ports.Add(new Port {id=@"ACPI\PNP0501\0",parent="ROOT",port=targetNfc,label="Communications Port ("+targetNfc+")",present=true});
            r.inventory.reserved=r.inventory.reserved.Concat(new[]{role}).ToArray();
            r.inventory.live=r.inventory.live.Concat(new[]{role}).ToArray();
            var withNfc=Planner.Build(r);
            Check(withNfc.nfc==targetNfc,"includeNfc=true targets COM1/COM2");
            Check(withNfc.changes.Any(c=>c.id==nfcPort.id && c.kind=="nfc" && c.to==targetNfc && c.friendly=="ArcDeck "+role+"P 读卡器 ("+targetNfc+")"),"nfc change friendly name and kind");
            Check(withNfc.changes.Any(c=>c.id==@"ACPI\PNP0501\0" && c.kind=="conflict" && Planner.Number(c.to)>=30),"motherboard COM1/COM2 conflict evicted to COM30+");
            Check(Planner.TargetNumbers(withNfc).Contains(role),"TargetNumbers includes nfc port");
            var fake=new Fake(r.inventory);
            Check(Transaction.Run(r,fake,v=>{}).ok,"4-CDC NFC transaction success");
            Check(fake.data.ports.Single(p=>p.id==nfcPort.id).port==targetNfc,"MI_09 moved to COM1/COM2");
            var repeat=Copy(r);repeat.inventory=fake.Scan();repeat.managementPort=withNfc.management;
            Check(!Planner.Build(repeat).needsAdmin,"4-CDC NFC idempotence");
        }
        {
            // Conflict eviction skips protected COM1/COM2 even when includeNfc=false.
            var r=Fixture(1);
            r.inventory.ports.Add(new Port {id="OLD3",parent="ROOT",port="COM3",label="Other (COM3)",present=true});
            r.inventory.reserved=new[]{34,35,36,3};
            r.inventory.live=r.inventory.reserved;
            var plan=Planner.Build(r);
            var conflict=plan.changes.Single(c=>c.id=="OLD3");
            Check(Planner.Number(conflict.to)>=30 && Planner.Number(conflict.to)!=1 && Planner.Number(conflict.to)!=2,"conflict avoids COM1/COM2");

            // PRIME combo also supports includeNfc=true on the paired RP2040 MI_09.
            var touch=new Port {id=@"USB\VID_0416&PID_1100&MI_01\7&COMBO_NFC&0&0001",
                parent=@"USB\VID_0416&PID_1100\6&COMBO_NFC&0&1",port="COM43",present=true,label="PRIME Touch"};
            var rCombo=Fixture(1);
            string parent="USB\\VID_AFF1&PID_52A5\\"+rCombo.serial;
            var nfc=new Port {id=parent.Substring(0,parent.LastIndexOf('\\'))+"&MI_09\\7&TEST&0&09",
                parent=parent,port="COM37",present=true,label="USB Serial Device (COM37)"};
            rCombo.inventory.ports.Add(touch);
            rCombo.inventory.ports.Add(nfc);
            rCombo.inventory.reserved=new[]{34,35,36,37,43};
            rCombo.inventory.live=rCombo.inventory.reserved;
            rCombo.primeId=touch.id;rCombo.primePort=touch.port;rCombo.includeNfc=true;
            var comboPlan=Planner.Build(rCombo);
            Check(comboPlan.touch=="COM3" && comboPlan.lighting=="COM21" && comboPlan.nfc=="COM1","PRIME combo with NFC targets");
            Check(Transaction.Run(rCombo,new Fake(rCombo.inventory),v=>{}).ok,"PRIME combo with NFC transaction");
        }
        foreach(int low in new[]{1,2}) foreach(int which in new[]{0,1,2}) {
            // includeNfc=false never rewrites/releases COM1/COM2, even for our own touch/management/lighting.
            var r=Fixture(1);
            r.inventory.ports[which].port="COM"+low;
            if(which==1) r.managementPort="COM"+low;
            r.inventory.reserved=r.inventory.reserved.Where(n=>n!=34+which).Concat(new[]{low}).ToArray();
            r.inventory.live=r.inventory.reserved;
            bool refused=false;string message=null;
            try{Planner.Build(r);}catch(Exception e){refused=true;message=e.Message;}
            Check(refused && message.Contains("COM"+low) && message.Contains(r.inventory.ports[which].label),"includeNfc=false refuses COM1/COM2 change and names occupant");
            var fake=new Fake(r.inventory);refused=false;
            try{Transaction.Run(r,fake,v=>{});}catch{refused=true;}
            Check(refused && fake.events.Count==0,"includeNfc=false COM1/COM2 guard does zero mutations after elevation");
        }
        {
            // includeNfc=false leaves a motherboard COM1 alone; opting in still migrates it explicitly.
            var r=Fixture(1);
            string parent="USB\\VID_AFF1&PID_52A5\\"+r.serial;
            r.inventory.ports.Add(new Port {id=parent.Substring(0,parent.LastIndexOf('\\'))+"&MI_09\\7&TEST&0&09",parent=parent,port="COM37",present=true,label="USB Serial Device (COM37)"});
            r.inventory.ports.Add(new Port {id=@"ACPI\PNP0501\0",parent="ROOT",port="COM1",label="Communications Port (COM1)",present=true});
            r.inventory.reserved=new[]{1,34,35,36,37};r.inventory.live=r.inventory.reserved;
            var plain=Planner.Build(r);
            Check(plain.changes.All(c=>Planner.Number(c.from)>2 && Planner.Number(c.to)>2),"includeNfc=false keeps motherboard COM1");
            var fake=new Fake(r.inventory);
            Check(Transaction.Run(r,fake,v=>{}).ok && fake.events.Count(e=>e=="release")>0 && fake.data.reserved.Contains(1) && fake.data.ports.Single(p=>p.id==@"ACPI\PNP0501\0").port=="COM1","includeNfc=false transaction never releases COM1");
            r.includeNfc=true;
            Check(Planner.Build(r).changes.Any(c=>c.id==@"ACPI\PNP0501\0" && c.from=="COM1"),"includeNfc=true migrates COM1 explicitly");
        }
        {
            // --plan stdin is UTF-8: a Chinese friendly name round-trips and the repeat plan is idempotent.
            var r=Fixture(1);r.includeNfc=true;
            string parent="USB\\VID_AFF1&PID_52A5\\"+r.serial;
            r.inventory.ports.Add(new Port {id=parent.Substring(0,parent.LastIndexOf('\\'))+"&MI_09\\7&TEST&0&09",parent=parent,port="COM37",present=true,label="USB Serial Device (COM37)"});
            r.inventory.reserved=new[]{34,35,36,37};r.inventory.live=r.inventory.reserved;
            var fake=new Fake(r.inventory);
            Check(Transaction.Run(r,fake,v=>{}).ok,"UTF-8 fixture applied");
            var repeat=Copy(r);repeat.inventory=fake.Scan();repeat.managementPort=Planner.Build(r).management;
            var bytes=new System.Text.UTF8Encoding(false).GetBytes(new JavaScriptSerializer{MaxJsonLength=4*1024*1024}.Serialize(repeat).Replace("\\u8bfb\\u5361\\u5668","读卡器"));
            var parsed=Program.ReadRequest(new System.IO.MemoryStream(bytes));
            Check(parsed.inventory.ports.Any(p=>p.friendly=="ArcDeck 1P 读卡器 (COM1)"),"UTF-8 stdin keeps Chinese friendly name");
            Check(!Planner.Build(parsed).needsAdmin,"UTF-8 stdin repeat plan is idempotent");
        }
    }
}
