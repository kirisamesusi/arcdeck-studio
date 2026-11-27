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
        public Inventory data;public List<string> events=new List<string>();public int failWrite,writeCount;public bool busy,failEnable,failDisable,failClaim;
        public Fake(Inventory i){data=Copy(i);}
        public Inventory Scan(){return Copy(data);}
        public void Probe(Port p){events.Add("probe");if(busy)throw new Exception("busy");}
        public void Disable(Port p){events.Add("disable");data.ports.Single(x=>x.id==p.id).disabled=true;if(failDisable){failDisable=false;throw new Exception("partial disable failure");}}
        public void Enable(Port p){events.Add("enable");data.ports.Single(x=>x.id==p.id).disabled=false;if(failEnable)throw new Exception("restart required");}
        public void Write(Port p,string number,string friendly){events.Add("write");var row=data.ports.Single(x=>x.id==p.id);row.port=number;row.friendly=friendly;if(++writeCount==failWrite)throw new Exception("partial write failure");}
        public void Claim(int n){events.Add("claim");if(failClaim){failClaim=false;throw new Exception("racing reservation");}if(data.reserved.Contains(n))throw new Exception("claimed");data.reserved=data.reserved.Concat(new[]{n}).ToArray();}
        public void Release(int n){events.Add("release");data.reserved=data.reserved.Where(x=>x!=n).ToArray();}
    }
    public static void Run() {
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
            Check(result.ok && result.restartRequired,"restart failure disclosed");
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
            r.primeId=touch.id;r.primePort=touch.port;r.role=2;
            var plan=Planner.Build(r);
            Check(plan.touch=="COM4" && plan.management==null && plan.lighting==null,"PRIME only assigns touch");
            Check(plan.changes.Count==2 && plan.changes.Any(c=>c.id=="OCCUPIED" && Planner.Number(c.to)>=30),"PRIME moves only the target conflict");
            var fake=new Fake(r.inventory);
            Check(Transaction.Run(r,fake,v=>{}).ok && fake.data.ports.Single(p=>p.id==touch.id).port=="COM4","PRIME transaction success");
            r.primePort="COM42";
            bool refused=false;try{Planner.Build(r);}catch{refused=true;}Check(refused,"PRIME stale serial port refused");
            r.primeId=r.inventory.ports[0].id;r.primePort=r.inventory.ports[0].port;
            refused=false;try{Planner.Build(r);}catch{refused=true;}Check(refused,"PRIME request cannot select Curva");
        }
    }
}
