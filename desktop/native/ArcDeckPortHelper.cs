// Windows-only COM assignment helper. Inventory and planning never mutate devices.
// Apply recomputes the constrained plan after elevation and journals before writes.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

public class Port {
    public string id, parent, port, label, friendly;
    public bool present, disabled;
}
public class Inventory {
    public List<Port> ports = new List<Port>();
    public int[] reserved = new int[0], live = new int[0];
}
public class Request {
    public int schema = 1, role;
    public string serial, managementPort, primeId, primePort;
    public bool includeNfc;
    public Inventory inventory;
}
public class Change {
    public string id, from, to, label, friendly, kind;
}
public class Plan {
    public int role;
    public string serial, managementId, touch, lighting, management, nfc;
    public List<Change> changes = new List<Change>();
    public List<int> stale = new List<int>(), claims = new List<int>();
    public bool needsAdmin;
}
public class Result {
    // portsWritten: every new PortName/FriendlyName is in the registry, even when
    // ok=false because an interface did not come back online afterwards.
    public bool ok, rebootRecommended, restartRequired, rollbackComplete, portsWritten;
    public string error, message, backup;
    public Plan plan;
    public List<string> warnings = new List<string>();
}
public interface IPortSystem {
    Inventory Scan();
    void Probe(Port port);
    void Disable(Port port);
    void Enable(Port port);
    void Write(Port port, string number, string friendly);
    void Claim(int number);
    void Release(int number);
}
public static class Planner {
    public static int Number(string value) {
        int n;
        if(value == null || !Regex.IsMatch(value,"^COM[1-9][0-9]{0,3}$") || !Int32.TryParse(value.Substring(3),out n) || n>4096)
            throw new Exception("COM 编号无效");
        return n;
    }
    public static Plan Build(Request r) {
        if(r==null || r.schema!=1 || (r.role!=1 && r.role!=2) || r.inventory==null)
            throw new Exception("设备角色或身份无效");
        var inv=r.inventory;
        if(inv.ports==null || inv.reserved==null || inv.live==null || inv.ports.Count>10000 || inv.ports.Any(p=>p==null || String.IsNullOrEmpty(p.id) || String.IsNullOrEmpty(p.parent)))
            throw new Exception("端口清单不完整");
        if(inv.ports.Select(p=>p.id.ToUpperInvariant()).Distinct().Count()!=inv.ports.Count)
            throw new Exception("设备实例重复");
        foreach(var p in inv.ports) Number(p.port);
        if(inv.reserved.Concat(inv.live).Any(n=>n<1 || n>4096)) throw new Exception("系统端口记录无效");
        var plan=new Plan {role=r.role,touch=r.role==1?"COM3":"COM4"};
        var taken=new HashSet<int>(inv.reserved.Concat(inv.live).Concat(inv.ports.Select(p=>Number(p.port))).Concat(new[]{1,2,3,4,21,22}));
        Func<string> allocate=()=> {for(int n=30;n<=4096;n++) if(taken.Add(n)) return "COM"+n; throw new Exception("COM30 以上没有可用编号");};
        var devices=SelectPorts(r,plan);
        var own=new HashSet<string>(devices.Select(p=>p.Item1.id),StringComparer.OrdinalIgnoreCase);
        var goals=new HashSet<string>(devices.Select(p=>p.Item2).Where(p=>p!=null),StringComparer.OrdinalIgnoreCase);
        var conflicts=inv.ports.Where(p=>goals.Contains(p.port) && !own.Contains(p.id)).OrderBy(p=>p.id,StringComparer.Ordinal).ToList();
        foreach(var p in conflicts) {
            var next=allocate();
            plan.changes.Add(new Change {id=p.id,from=p.port,to=next,label=p.label,kind="conflict",friendly=Regex.Replace(p.label??p.id,@"\s*\(COM\d+\)$", "")+" ("+next+")"});
        }
        foreach(var pair in devices) {
            var destination=pair.Item2;
            if(destination==null) plan.management=destination=allocate();
            var friendly=pair.Item4+" ("+destination+")";
            if(pair.Item1.port!=destination || pair.Item1.friendly!=friendly)
                plan.changes.Add(new Change {id=pair.Item1.id,from=pair.Item1.port,to=destination,label=pair.Item1.label,kind=pair.Item3,friendly=friendly});
        }
        if(!r.includeNfc) {
            // COM1/COM2 belong to the card readers (or the motherboard). Without an
            // explicit NFC opt-in we never rewrite or release them, not even when
            // one of our own interfaces currently sits there.
            var guarded=plan.changes.FirstOrDefault(c=>{int a=Number(c.from),b=Number(c.to);return a==1||a==2||b==1||b==2;});
            if(guarded!=null) {
                var at=Number(guarded.from)<=2?guarded.from:guarded.to;
                throw new Exception(at+" 当前被「"+(guarded.label??guarded.id)+"」占用；未纳管读卡器时不会改写或释放 COM1/COM2，请先在设备管理器中将该接口改到其他编号，或开启读卡器纳管后重试");
            }
        }
        foreach(int n in TargetNumbers(plan)) {
            var owners=inv.ports.Where(p=>Number(p.port)==n).ToList();
            if(inv.live.Contains(n) && !owners.Any(p=>p.present && !p.disabled)) throw new Exception("COM"+n+" 正被无法识别的驱动使用，未修改任何端口");
            if(inv.reserved.Contains(n) && owners.Count==0) plan.stale.Add(n);
            if(!inv.reserved.Contains(n)) plan.claims.Add(n);
        }
        plan.needsAdmin=plan.changes.Count>0 || plan.stale.Count>0 || plan.claims.Count>0;
        return plan;
    }
    public static IEnumerable<int> TargetNumbers(Plan plan) {
        return new[]{plan.touch,plan.lighting,plan.management,plan.nfc}.Where(p=>p!=null).Select(Number);
    }
    static Tuple<Port,string,string,string>[] SelectPorts(Request r,Plan plan) {
        var inv=r.inventory;
        var list=new List<Tuple<Port,string,string,string>>();
        Port primeTouch=null;
        if(r.primeId!=null) {
            Number(r.primePort);
            var port=inv.ports.SingleOrDefault(p=>String.Equals(p.id,r.primeId,StringComparison.OrdinalIgnoreCase));
            if(port==null || !port.present || port.disabled || port.port!=r.primePort ||
                !Regex.IsMatch(port.id,@"^USB\\VID_0416&PID_1100&MI_01\\",RegexOptions.IgnoreCase) ||
                !Regex.IsMatch(port.parent,@"^USB\\VID_0416&PID_1100\\",RegexOptions.IgnoreCase))
                throw new Exception("未识别到指定的 PRIME Touch 虚拟串口");
            primeTouch=port;
            list.Add(Tuple.Create(port,plan.touch,"touch","PRIME Touch "+r.role+"P"));
            if(r.serial==null) {
                if(r.includeNfc) throw new Exception("设备身份无效");
                return list.ToArray();
            }
        }
        if(r.serial==null || !Regex.IsMatch(r.serial,"^[0-9A-Fa-f]{16}$")) throw new Exception("设备身份无效");
        Number(r.managementPort);
        var parent="USB\\VID_AFF1&PID_"+(r.role==1?"52A5":"52A6")+"\\"+r.serial;
        var siblings=inv.ports.Where(p=>String.Equals(p.parent,parent,StringComparison.OrdinalIgnoreCase) && p.present).ToList();
        Func<string,Port> find=mi=> {
            var found=siblings.Where(p=>Regex.IsMatch(p.id,"^USB\\\\VID_AFF1&PID_"+(r.role==1?"52A5":"52A6")+"&MI_"+mi+"\\\\",RegexOptions.IgnoreCase)).ToList();
            if(found.Count!=1) throw new Exception("没有完整识别同一块板的接口，请重新插拔设备后重试");
            return found[0];
        };
        var manager=find("02"); var light=find("04");
        if(!String.Equals(manager.port,r.managementPort,StringComparison.OrdinalIgnoreCase)) throw new Exception("管理接口身份不一致，请重新连接");
        if(primeTouch==null) {
            var game=find("00");
            if(game.disabled || manager.disabled || light.disabled) throw new Exception("设备接口不完整或已禁用");
            list.Add(Tuple.Create(game,plan.touch,"touch","ArcDeck "+r.role+"P 触摸"));
        } else if(manager.disabled || light.disabled) {
            throw new Exception("设备接口不完整或已禁用");
        }
        plan.serial=r.serial.ToUpperInvariant();
        plan.managementId=manager.id;
        plan.lighting=r.role==1?"COM21":"COM22";
        plan.management=Number(manager.port)>=30 && inv.ports.Count(p=>p.port==manager.port)==1 ? manager.port : null;
        list.Add(Tuple.Create(manager,plan.management,"management","ArcDeck "+r.role+"P 管理"));
        list.Add(Tuple.Create(light,plan.lighting,"lighting","ArcDeck "+r.role+"P 灯光"));
        if(r.includeNfc) {
            var nfc=find("09");
            if(nfc.disabled) throw new Exception("读卡器接口已禁用");
            plan.nfc=r.role==1?"COM1":"COM2";
            list.Add(Tuple.Create(nfc,plan.nfc,"nfc","ArcDeck "+r.role+"P 读卡器"));
        }
        return list.ToArray();
    }
    public static string Fingerprint(Inventory i) {
        var text=String.Join("\n",i.ports.OrderBy(p=>p.id,StringComparer.Ordinal).Select(p=>p.id+"|"+p.parent+"|"+p.port+"|"+p.friendly+"|"+p.present+"|"+p.disabled))+
            "\nR:"+String.Join(",",i.reserved.OrderBy(n=>n))+"\nL:"+String.Join(",",i.live.OrderBy(n=>n));
        using(var sha=SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(text))).Replace("-","");
    }
}
// Read-only reader check over the RP2040 management port (CV frames, CRC16-CCITT,
// same wire format as io/device_io.cpp Management::request): cmd 1 must report
// the planned board serial and cmd 21 must report module == 2 (ready).
// Returns null when ready, otherwise the reason to abort.
public static class ReaderProbe {
    const int Timeout=800;
    public static ushort Crc16(byte[] b,int offset,int count) {
        ushort crc=0xffff;
        for(int i=offset;i<offset+count;i++) {
            crc^=(ushort)(b[i]<<8);
            for(int bit=0;bit<8;bit++) crc=(ushort)((crc&0x8000)!=0?(crc<<1)^0x1021:crc<<1);
        }
        return crc;
    }
    public static byte[] Frame(byte cmd,byte seq) {
        var f=new byte[]{(byte)'C',(byte)'V',1,cmd,seq,0,0,0,0};
        ushort crc=Crc16(f,2,5);f[7]=(byte)crc;f[8]=(byte)(crc>>8);
        return f;
    }
    // Parses one reply out of `data`; returns the payload after the status byte,
    // null while incomplete. Throws on a device error status.
    public static byte[] Parse(List<byte> data,byte cmd,byte seq) {
        for(;;) {
            int start=-1;
            for(int i=0;i+1<data.Count;i++) if(data[i]=='C' && data[i+1]=='V') {start=i;break;}
            if(start<0) {if(data.Count>0 && data[data.Count-1]=='C') data.RemoveRange(0,data.Count-1); else data.Clear();return null;}
            data.RemoveRange(0,start);
            if(data.Count<7) return null;
            int length=data[5]|(data[6]<<8);
            if(data[2]!=1 || length==0 || length>256) {data.RemoveAt(0);continue;}
            if(data.Count<length+9) return null;
            var packet=data.GetRange(0,length+9).ToArray();
            data.RemoveRange(0,length+9);
            if(Crc16(packet,2,length+5)!=(packet[length+7]|(packet[length+8]<<8)) || packet[3]!=(cmd|0x80) || packet[4]!=seq) continue;
            if(packet[7]!=0) throw new Exception("固件返回错误状态 "+packet[7]);
            var payload=new byte[length-1];Array.Copy(packet,8,payload,0,length-1);
            return payload;
        }
    }
    static byte[] Ask(System.IO.Ports.SerialPort port,byte cmd,byte seq) {
        var frame=Frame(cmd,seq);port.Write(frame,0,frame.Length);
        var deadline=DateTime.UtcNow.AddMilliseconds(Timeout);var data=new List<byte>();var buffer=new byte[512];
        for(;;) {
            var left=(int)(deadline-DateTime.UtcNow).TotalMilliseconds;
            if(left<=0) throw new Exception("管理接口应答超时");
            port.ReadTimeout=left;
            int n=port.Read(buffer,0,buffer.Length);
            for(int i=0;i<n;i++) data.Add(buffer[i]);
            var reply=Parse(data,cmd,seq);
            if(reply!=null) return reply;
        }
    }
    public static string Evaluate(string serial,byte[] info,byte[] status) {
        Dictionary<string,object> doc=null;
        try {doc=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(Encoding.UTF8.GetString(info));} catch {}
        object found=null;
        if(doc==null || !doc.TryGetValue("serial",out found) || !String.Equals(found as string,serial,StringComparison.OrdinalIgnoreCase))
            return "管理接口上已不是同一块板，未修改任何端口，请重新预览";
        if(status==null || status.Length!=36) return "读卡器状态数据无效，未修改任何端口，请重新预览";
        if(status[0]!=2) return "读卡器模块已断开或未就绪，未修改 COM1/COM2 或任何端口，请重新预览";
        return null;
    }
    public static string Check(string managementPort,string serial) {
        try {
            using(var port=new System.IO.Ports.SerialPort(managementPort,115200,System.IO.Ports.Parity.None,8,System.IO.Ports.StopBits.One)) {
                port.Handshake=System.IO.Ports.Handshake.None;port.DtrEnable=true;port.RtsEnable=false;
                port.ReadTimeout=Timeout;port.WriteTimeout=Timeout;
                port.Open();port.DiscardInBuffer();
                var info=Ask(port,1,1);
                var status=Ask(port,21,2);
                return Evaluate(serial,info,status);
            }
        } catch(Exception e) {
            return "提权后无法复核读卡器（"+managementPort+"）："+e.Message+"；未修改任何端口，请重新预览";
        }
    }
}
public static class Transaction {
    // Injectable for the in-memory self-test; the real probe opens the port.
    public static Func<string,string,string> ReaderCheck=ReaderProbe.Check;
    public static Result Run(Request request, IPortSystem system, Action<object> journal) {
        return Run(request,system,journal,ReaderCheck);
    }
    public static Result Run(Request request, IPortSystem system, Action<object> journal, Func<string,string,string> readerCheck) {
        var current=system.Scan();
        if(Planner.Fingerprint(current)!=Planner.Fingerprint(request.inventory)) throw new Exception("端口状态在检查后发生变化，未修改任何端口，请重新应用");
        var plan=Planner.Build(request);
        var result=new Result {ok=false,plan=plan,rebootRecommended=true};
        if(!plan.needsAdmin) {result.ok=true;result.message="端口已经适配；如游戏仍无法连接，建议手动重启电脑。";return result;}
        // The host's last cmd 21 ran before the UAC prompt: re-check the reader
        // after elevation, before any interface is stopped or renamed, so a
        // reader unplugged meanwhile never costs the motherboard its COM1/COM2.
        if(request.includeNfc) {
            string refused;
            try {refused=readerCheck(request.managementPort,request.serial);}
            catch(Exception e) {refused="提权后无法复核读卡器："+e.Message+"；未修改任何端口，请重新预览";}
            if(refused!=null) throw new Exception(refused);
        }
        var changed=plan.changes.Select(c=>current.ports.Single(p=>p.id==c.id)).ToList();
        foreach(var p in changed) if(p.present && !p.disabled) system.Probe(p);
        // A high destination must not be an unregistered live symbolic link.
        var touched=new HashSet<int>(plan.changes.SelectMany(c=>new[]{Planner.Number(c.from),Planner.Number(c.to)}).Concat(plan.claims).Concat(plan.stale));
        var before=new HashSet<int>(current.reserved);
        var claimed=new HashSet<int>(); var released=new HashSet<int>();
        var disabled=new List<Port>(); var written=new List<Port>(); bool enableFailed=false;
        journal(new {schema=1,time=DateTime.UtcNow.ToString("o"),request=request,plan=plan});
        try {
            // Disable affected interfaces before reassigning, including swaps. This
            // prevents an old DOS name colliding with another interface's new name.
            foreach(var p in changed) if(p.present && !p.disabled) {disabled.Add(p);system.Disable(p);}
            var stopped=system.Scan();
            foreach(var c in plan.changes) {
                int dest=Planner.Number(c.to);
                if(stopped.live.Contains(dest)) throw new Exception("COM"+dest+" 停用设备后仍被占用，未修改任何端口");
            }
            foreach(int n in touched) if(before.Contains(n)) {system.Release(n);released.Add(n);}
            var final=current.ports.ToDictionary(p=>p.id,p=>Planner.Number(p.port));
            foreach(var c in plan.changes) final[c.id]=Planner.Number(c.to);
            foreach(int n in touched.Where(n=>final.Values.Contains(n))) {system.Claim(n);claimed.Add(n);}
            foreach(var c in plan.changes) {
                var p=current.ports.Single(x=>x.id==c.id);
                written.Add(p); // Include partial PortName/FriendlyName failures.
                system.Write(p,c.to,c.friendly);
            }
            var check=system.Scan();
            foreach(var c in plan.changes) if(!check.ports.Any(p=>p.id==c.id && p.port==c.to && p.friendly==c.friendly)) throw new Exception("端口写入后核对失败");
            foreach(int n in touched.Where(n=>final.Values.Contains(n))) if(!check.reserved.Contains(n)) throw new Exception("端口占用记录核对失败");
            result.ok=result.portsWritten=true;
        } catch(Exception error) {
            result.error=error.Message;
            result.rollbackComplete=true;
            foreach(var p in written.AsEnumerable().Reverse()) try {system.Write(p,p.port,p.friendly);} catch(Exception e) {result.rollbackComplete=false;result.warnings.Add(e.Message);}
            foreach(int n in claimed) try {system.Release(n);} catch(Exception e) {result.rollbackComplete=false;result.warnings.Add(e.Message);}
            foreach(int n in released) try {system.Claim(n);} catch(Exception e) {result.rollbackComplete=false;result.warnings.Add(e.Message);}
            if(result.rollbackComplete) {
                try {var restored=system.Scan();
                    result.rollbackComplete=written.All(p=>restored.ports.Any(q=>q.id==p.id && q.port==p.port && q.friendly==p.friendly)) && touched.All(n=>restored.reserved.Contains(n)==before.Contains(n));
                }catch(Exception e){result.rollbackComplete=false;result.warnings.Add("无法核对恢复状态："+e.Message);}
            }
        } finally {
            foreach(var p in disabled) try {system.Enable(p);} catch(Exception e) {enableFailed=true;result.restartRequired=true;if(!result.ok)result.rollbackComplete=false;result.warnings.Add(p.port+" 设备恢复需重启："+e.Message);}
        }
        bool offline=enableFailed;
        if(result.ok) {
            try {
                // Registry numbers alone are not "done": every interface that was
                // online before must be enabled again and live under its new name.
                List<string> missing=null;
                for(int attempt=0;;attempt++) {
                    var after=system.Scan();
                    if(plan.changes.Any(c=>!after.ports.Any(p=>p.id==c.id && p.port==c.to)) || Planner.TargetNumbers(plan).Any(n=>!after.reserved.Contains(n))) throw new Exception("驱动恢复后端口记录未保持一致");
                    missing=new List<string>();
                    foreach(var p in disabled) {
                        var change=plan.changes.FirstOrDefault(c=>c.id==p.id);
                        int expected=Planner.Number(change!=null?change.to:p.port);
                        var now=after.ports.FirstOrDefault(q=>q.id==p.id);
                        if(now==null || !now.present || now.disabled || !after.live.Contains(expected))
                            missing.Add("COM"+expected+"（"+(p.label??p.id)+"）尚未恢复在线");
                    }
                    if(missing.Count==0 || attempt>=3) break;
                    Thread.Sleep(400); // PnP restarts the driver asynchronously.
                }
                if(missing.Count>0) {offline=true;result.warnings.AddRange(missing);}
            }catch(Exception e){result.ok=false;result.rollbackComplete=false;result.restartRequired=true;result.error=e.Message+"，请重启电脑后重新应用。";}
            if(result.ok && offline) {
                // Numbers stay written (no rollback): a reboot brings the devices up on them.
                result.ok=false;result.rollbackComplete=false;result.restartRequired=true;
                result.error="端口号已写入，但设备未能立即恢复在线，请手动重启电脑";
            }
        }
        result.message=result.ok ? "COM 口适配完成，建议手动重启电脑后再打开游戏。" :
            offline && result.portsWritten ? "端口号已写入，但设备未能立即恢复在线，请手动重启电脑后再打开游戏。" :
            result.rollbackComplete ? "改号失败，已恢复原编号。" : "改号失败，部分恢复未完成；请手动重启电脑并查看备份记录。";
        return result;
    }
}

public sealed class WindowsPorts : IPortSystem, IDisposable {
    static readonly IntPtr Invalid=new IntPtr(-1);
    IntPtr database=IntPtr.Zero;
    public bool restartRequired;
    [StructLayout(LayoutKind.Sequential)] public struct Dev {public uint size;public Guid guid;public uint inst;public IntPtr reserved;}
    [StructLayout(LayoutKind.Sequential)] struct PropChange {public uint size,function,state,scope,profile;}
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct InstallParams {public uint size,flags,flagsEx;public IntPtr parent,handler,context,queue,reserved;public uint reserved2;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)]public string path;}
    [DllImport("setupapi.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr SetupDiGetClassDevsW(IntPtr guid,string enumerator,IntPtr parent,uint flags);
    [DllImport("setupapi.dll",SetLastError=true)] static extern bool SetupDiEnumDeviceInfo(IntPtr set,uint index,ref Dev dev);
    [DllImport("setupapi.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool SetupDiGetDeviceInstanceIdW(IntPtr set,ref Dev dev,StringBuilder id,uint size,out uint needed);
    [DllImport("setupapi.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool SetupDiGetDeviceRegistryPropertyW(IntPtr set,ref Dev dev,uint property,out uint type,byte[] data,uint size,out uint needed);
    [DllImport("setupapi.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool SetupDiSetDeviceRegistryPropertyW(IntPtr set,ref Dev dev,uint property,byte[] data,uint size);
    [DllImport("setupapi.dll",SetLastError=true)] static extern IntPtr SetupDiOpenDevRegKey(IntPtr set,ref Dev dev,uint scope,uint profile,uint keyType,uint access);
    [DllImport("setupapi.dll",SetLastError=true)] static extern bool SetupDiSetClassInstallParamsW(IntPtr set,ref Dev dev,ref PropChange change,uint size);
    [DllImport("setupapi.dll",SetLastError=true)] static extern bool SetupDiCallClassInstaller(uint function,IntPtr set,ref Dev dev);
    [DllImport("setupapi.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool SetupDiGetDeviceInstallParamsW(IntPtr set,ref Dev dev,ref InstallParams parameters);
    [DllImport("setupapi.dll")] static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);
    [DllImport("cfgmgr32.dll")] static extern uint CM_Get_Parent(out uint parent,uint child,uint flags);
    [DllImport("cfgmgr32.dll",CharSet=CharSet.Unicode)] static extern uint CM_Get_Device_IDW(uint inst,StringBuilder id,uint size,uint flags);
    [DllImport("cfgmgr32.dll")] static extern uint CM_Get_DevNode_Status(out uint status,out uint problem,uint inst,uint flags);
    [DllImport("msports.dll")] static extern int ComDBOpen(out IntPtr db);
    [DllImport("msports.dll")] static extern int ComDBClose(IntPtr db);
    [DllImport("msports.dll")] static extern int ComDBClaimPort(IntPtr db,uint number,bool force,out bool forced);
    [DllImport("msports.dll")] static extern int ComDBReleasePort(IntPtr db,uint number);
    [DllImport("msports.dll")] static extern int ComDBGetCurrentPortUsage(IntPtr db,IntPtr bytes,uint size,uint report,out uint capacity);
    [DllImport("msports.dll")] static extern int ComDBResizeDatabase(IntPtr db,uint size);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint QueryDosDeviceW(string name,StringBuilder target,int size);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFileW(string name,uint access,uint share,IntPtr security,uint mode,uint flags,IntPtr template);
    static Exception Error(string action) {return new Exception(action+"："+new Win32Exception(Marshal.GetLastWin32Error()).Message);}
    static string Id(IntPtr set,ref Dev dev) {uint n;var s=new StringBuilder(2048);if(!SetupDiGetDeviceInstanceIdW(set,ref dev,s,2048,out n)) throw Error("读取设备身份失败");return s.ToString().ToUpperInvariant();}
    static string Property(IntPtr set,ref Dev dev,uint prop) {uint type,n;var b=new byte[8192];if(!SetupDiGetDeviceRegistryPropertyW(set,ref dev,prop,out type,b,(uint)b.Length,out n)) return null;return Encoding.Unicode.GetString(b,0,(int)n).TrimEnd('\0');}
    static RegistryKey Key(IntPtr set,ref Dev dev,bool write) {var h=SetupDiOpenDevRegKey(set,ref dev,1,0,1,write?0x2001Fu:0x20019u);if(h==Invalid) {if(write) throw Error("打开设备参数失败");return null;}return RegistryKey.FromHandle(new SafeRegistryHandle(h,true));}
    static HashSet<string> Present() {
        var ids=new HashSet<string>();var set=SetupDiGetClassDevsW(IntPtr.Zero,null,IntPtr.Zero,6);if(set==Invalid) throw Error("读取已连接设备失败");
        try {for(uint i=0;;i++){var d=new Dev {size=(uint)Marshal.SizeOf(typeof(Dev))};if(!SetupDiEnumDeviceInfo(set,i,ref d)){if(Marshal.GetLastWin32Error()!=259)throw Error("枚举设备失败");break;}ids.Add(Id(set,ref d));}} finally {SetupDiDestroyDeviceInfoList(set);}return ids;
    }
    public Inventory Scan() {
        var result=new Inventory();var present=Present();var set=SetupDiGetClassDevsW(IntPtr.Zero,null,IntPtr.Zero,4);if(set==Invalid) throw Error("读取端口清单失败");
        try {for(uint i=0;;i++) {
            var d=new Dev {size=(uint)Marshal.SizeOf(typeof(Dev))};if(!SetupDiEnumDeviceInfo(set,i,ref d)){if(Marshal.GetLastWin32Error()!=259)throw Error("枚举设备失败");break;}
            using(var key=Key(set,ref d,false)) {
                var port=key==null?null:key.GetValue("PortName") as string;
                if(port==null || !Regex.IsMatch(port,"^COM[1-9][0-9]{0,3}$")) continue;
                Planner.Number(port);
                var id=Id(set,ref d);var parent="";uint p,status,problem;var sb=new StringBuilder(2048);
                if(CM_Get_Parent(out p,d.inst,0)==0 && CM_Get_Device_IDW(p,sb,2048,0)==0) parent=sb.ToString().ToUpperInvariant();
                if(parent.Length==0) parent="ROOT";
                bool disabled=CM_Get_DevNode_Status(out status,out problem,d.inst,0)==0 && problem==22;
                var friendly=Property(set,ref d,12);
                result.ports.Add(new Port {id=id,parent=parent,port=port,present=present.Contains(id),disabled=disabled,friendly=friendly,label=friendly??Property(set,ref d,0)??id});
            }
        }} finally {SetupDiDestroyDeviceInfoList(set);}
        using(var key=Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\COM Name Arbiter")) {
            var bytes=key==null?null:key.GetValue("ComDB") as byte[];
            if(bytes==null || bytes.Length<32) throw new Exception("无法完整读取 Windows COM 占用记录");
            result.reserved=Enumerable.Range(1,Math.Min(4096,bytes.Length*8)).Where(n=>(bytes[(n-1)/8]&(1<<((n-1)%8)))!=0).ToArray();
        }
        var live=new List<int>();for(int n=1;n<=4096;n++) {var sb=new StringBuilder(32768);if(QueryDosDeviceW("COM"+n,sb,sb.Capacity)>0)live.Add(n);else if(Marshal.GetLastWin32Error()!=2 && Marshal.GetLastWin32Error()!=3) throw Error("读取活动端口失败");}
        result.live=live.ToArray();return result;
    }
    void With(Port port,Action<IntPtr,Dev> action) {
        var set=SetupDiGetClassDevsW(IntPtr.Zero,null,IntPtr.Zero,4);if(set==Invalid)throw Error("读取设备失败");
        try {for(uint i=0;;i++){var d=new Dev {size=(uint)Marshal.SizeOf(typeof(Dev))};if(!SetupDiEnumDeviceInfo(set,i,ref d))throw new Exception("设备已移除："+port.id);if(Id(set,ref d)==port.id){action(set,d);return;}}} finally{SetupDiDestroyDeviceInfoList(set);}
    }
    public void Probe(Port p) {
        using(var handle=CreateFileW(@"\\.\"+p.port,0xC0000000,0,IntPtr.Zero,3,0,IntPtr.Zero)) {
            if(handle.IsInvalid)throw new Exception(p.port+" 被其他程序占用或当前不可访问，请关闭游戏及串口工具后重试（"+new Win32Exception(Marshal.GetLastWin32Error()).Message+"）");
        }
    }
    void State(Port p,uint state) {With(p,(set,d)=>{
        var v=new PropChange {size=8,function=0x12,state=state,scope=1,profile=0};
        if(!SetupDiSetClassInstallParamsW(set,ref d,ref v,(uint)Marshal.SizeOf(typeof(PropChange))) || !SetupDiCallClassInstaller(0x12,set,ref d))throw Error("切换端口状态失败 "+p.port);
        var parameters=new InstallParams {size=(uint)Marshal.SizeOf(typeof(InstallParams))};
        if(!SetupDiGetDeviceInstallParamsW(set,ref d,ref parameters))throw Error("读取端口重启状态失败");
        restartRequired|=(parameters.flags&0x180)!=0;
        uint status,problem;
        if(state==2 && (CM_Get_DevNode_Status(out status,out problem,d.inst,0)!=0 || (status&8)!=0))throw new Exception(p.port+" 无法立即停用，请重启电脑后重试");
    });}
    public void Disable(Port p){State(p,2);}
    public void Enable(Port p){State(p,1);}
    public void Write(Port p,string number,string friendly) {With(p,(set,d)=>{
        using(var key=Key(set,ref d,true))key.SetValue("PortName",number,RegistryValueKind.String);
        byte[] bytes=friendly==null?null:Encoding.Unicode.GetBytes(friendly+"\0");
        if(!SetupDiSetDeviceRegistryPropertyW(set,ref d,12,bytes,bytes==null?0:(uint)bytes.Length))throw Error("写入端口名称失败");
    });}
    void OpenDB(){if(database==IntPtr.Zero){int code=ComDBOpen(out database);if(code!=0)throw new Win32Exception(code,"打开 COM 编号数据库失败");}}
    public void Claim(int n){OpenDB();uint capacity;int code=ComDBGetCurrentPortUsage(database,IntPtr.Zero,0,1,out capacity);if(code!=0)throw new Win32Exception(code);if(n>capacity){code=ComDBResizeDatabase(database,(uint)(((n+1023)/1024)*1024));if(code!=0)throw new Win32Exception(code);}bool forced;code=ComDBClaimPort(database,(uint)n,false,out forced);if(code!=0)throw new Win32Exception(code,"COM"+n+" 在改号期间被占用");}
    public void Release(int n){OpenDB();int code=ComDBReleasePort(database,(uint)n);if(code!=0)throw new Win32Exception(code,"释放 COM"+n+" 失败");}
    public void Dispose(){if(database!=IntPtr.Zero){ComDBClose(database);database=IntPtr.Zero;}}
}

public static class Program {
    static JavaScriptSerializer json=new JavaScriptSerializer {MaxJsonLength=4*1024*1024};
    static string Quote(string s){if(s.IndexOf('"')>=0 || s.IndexOf('\r')>=0 || s.IndexOf('\n')>=0)throw new Exception("参数路径无效");return "\""+s+"\"";}
    static void NewFile(string path,object value) {using(var stream=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.Read))using(var writer=new StreamWriter(stream,new UTF8Encoding(false)))writer.Write(json.Serialize(value));}
    static string Hash(byte[] b){using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(b)).Replace("-","").ToLowerInvariant();}
    static void ValidatePaths(string input,string output) {
        if(!Path.IsPathRooted(input) || !Path.IsPathRooted(output) || Path.GetDirectoryName(input)!=Path.GetDirectoryName(output) || File.Exists(output) || !File.Exists(input))throw new Exception("任务文件路径无效");
        var dir=new DirectoryInfo(Path.GetDirectoryName(input));while(dir!=null){if((dir.Attributes&FileAttributes.ReparsePoint)!=0)throw new Exception("任务目录不能是链接");dir=dir.Parent;}
        if((File.GetAttributes(input)&FileAttributes.ReparsePoint)!=0 || new FileInfo(input).Length>4*1024*1024)throw new Exception("任务文件无效");
    }
    // The host always writes UTF-8 JSON; Console.In would decode with the ANSI
    // code page and mangle Chinese friendly names (breaking idempotence).
    public static Request ReadRequest(Stream input) {
        using(var reader=new StreamReader(input,new UTF8Encoding(false),true)) return json.Deserialize<Request>(reader.ReadToEnd());
    }
    public static int Main(string[] args) {
        Console.OutputEncoding=new UTF8Encoding(false);
        try {
            if(args.Length==1 && args[0]=="--inventory") {using(var sys=new WindowsPorts())Console.Write(json.Serialize(sys.Scan()));return 0;}
            if(args.Length==1 && args[0]=="--plan") {Console.Write(json.Serialize(Planner.Build(ReadRequest(Console.OpenStandardInput()))));return 0;}
            if(args.Length==1 && args[0]=="--self-test") {HelperTests.Run();Console.Write("SELF TEST PASS");return 0;}
            if(args.Length!=4 || (args[0]!="--apply" && args[0]!="--elevate")) throw new Exception("不支持的操作");
            ValidatePaths(args[1],args[2]);
            if(!Regex.IsMatch(args[3],"^[a-f0-9]{64}$"))throw new Exception("任务摘要无效");
            var bytes=File.ReadAllBytes(args[1]);if(Hash(bytes)!=args[3])throw new Exception("任务内容已改变，端口未修改");
            if(args[0]=="--elevate") {
                try {
                    var info=new ProcessStartInfo {FileName=System.Reflection.Assembly.GetExecutingAssembly().Location,Arguments="--apply "+Quote(args[1])+" "+Quote(args[2])+" "+args[3],UseShellExecute=true,Verb="runas",WindowStyle=ProcessWindowStyle.Hidden};
                    using(var child=Process.Start(info)){child.WaitForExit();return child.ExitCode;}
                } catch(Win32Exception e){if(e.NativeErrorCode==1223)throw new Exception("已取消管理员授权，端口未修改");throw;}
            }
            if(!new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator))throw new Exception("修改 COM 口需要 Windows 管理员权限");
            using(var mutex=new Mutex(false,@"Global\ArcDeckStudioComAdapt")) {
                if(!mutex.WaitOne(5000))throw new Exception("另一个 COM 适配任务正在运行");
                try {
                    var request=json.Deserialize<Request>(Encoding.UTF8.GetString(bytes));
                    using(var sys=new WindowsPorts()) {
                        string backup=Path.Combine(Path.GetDirectoryName(args[1]),"backup.json");
                        var result=Transaction.Run(request,sys,value=>NewFile(backup,value));result.backup=File.Exists(backup)?backup:null;
                        result.restartRequired|=sys.restartRequired;NewFile(args[2],result);return result.ok?0:1;
                    }
                } finally {mutex.ReleaseMutex();}
            }
        } catch(Exception e) {
            var result=new Result {ok=false,error=e.Message,message="端口适配未完成"};
            if(args.Length==4 && args[0]=="--apply") try {ValidatePaths(args[1],args[2]);NewFile(args[2],result);} catch {}
            Console.Write(json.Serialize(result));return 1;
        }
    }
}
