using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class CaNoReboot {
    public class ControlInfo { public string id; public string name; public string type; public bool enabled; public bool offscreen; public bool selected; }
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, System.Text.StringBuilder text, int count);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, System.Text.StringBuilder text, int count);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr window, WindowCallback callback, IntPtr parameter);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr window);
    public static int WindowProcessId(IntPtr window) { uint process; GetWindowThreadProcessId(window,out process);return (int)process; }
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr window);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32.dll", SetLastError=true)] static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", SetLastError=true)] static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    public static string Title(IntPtr window) { var text=new System.Text.StringBuilder(2048); GetWindowText(window,text,text.Capacity); return text.ToString(); }
    public static string ClassName(IntPtr window) { var text=new System.Text.StringBuilder(256); GetClassName(window,text,text.Capacity); return text.ToString(); }
    public static bool Owns(IntPtr window) {uint process; GetWindowThreadProcessId(window,out process);return Array.IndexOf(ProcessIds(),(int)process)>=0;}
    public static bool Checked(IntPtr window) {IntPtr result;Check(SendMessageTimeout(window,0xF0,IntPtr.Zero,IntPtr.Zero,2,1000,out result)!=IntPtr.Zero);return result!=IntPtr.Zero;}
    public static bool Enabled(IntPtr window) {
        IntPtr current=window;
        while(current!=IntPtr.Zero) {
            if(!IsWindowEnabled(current))return false;
            if((GetWindowLong(current,-16)&0x40000000)==0)break;
            current=GetParent(current);
        }
        return true;
    }
    public static void Click(IntPtr window) {
        if(!Owns(window)||!IsWindowVisible(window)||!Enabled(window)||!IsButtonClass(ClassName(window))) throw new InvalidOperationException("Installer control ownership changed");
        IntPtr parent=GetParent(window);
        int style=GetWindowLong(window,-16)&15;
        int controlId=GetDlgCtrlID(window);
        // A native dialog may ignore BM_CLICK while inactive. Dispatch its single BN_CLICKED
        // notification directly for enabled push buttons, never both messages for one action.
        if((style==0||style==1)&&parent!=IntPtr.Zero&&Owns(parent)&&ClassName(parent)=="#32770"&&controlId>0&&controlId<=65535) {
            Check(PostMessage(parent,0x111,new IntPtr(controlId),window));
        } else {
            Check(PostMessage(window,0xF5,IntPtr.Zero,IntPtr.Zero));
        }
    }
    public static ControlInfo[] Controls(IntPtr parent) {
        if(!Owns(parent))throw new InvalidOperationException("Installer window ownership changed");
        var items=new System.Collections.Generic.List<ControlInfo>();
        EnumChildWindows(parent,delegate(IntPtr window,IntPtr unused){
            if(!Owns(window))return true;
            string cls=ClassName(window);string type=null;bool selected=false;
            if(IsButtonClass(cls)) {int style=GetWindowLong(window,-16)&15;type=(style==4||style==9)?"RadioButton":(style==2||style==3||style==5||style==6)?"CheckBox":"Button";if(type!="Button")selected=Checked(window);}
            else if(cls.Equals("Static",StringComparison.OrdinalIgnoreCase)||cls.Equals("TNewStaticText",StringComparison.OrdinalIgnoreCase)||cls.Equals("TStaticText",StringComparison.OrdinalIgnoreCase)||cls.StartsWith("WindowsForms10.STATIC.",StringComparison.OrdinalIgnoreCase))type="Text";
            if(cls.Equals("msctls_progress32",StringComparison.OrdinalIgnoreCase))type="ProgressBar";
            if(type!=null)items.Add(new ControlInfo{id=window.ToInt64().ToString(),name=Title(window),type=type,selected=selected,enabled=Enabled(window),offscreen=!IsWindowVisible(window)});
            return true;
        },IntPtr.Zero);
        return items.ToArray();
    }
    // Inno Setup uses VCL subclasses of the native button. UIA does not reliably
    // expose their Invoke/Selection patterns, so enumerate their HWNDs explicitly.
    // Keep this list exact: arbitrary custom controls must not receive clicks.
    static bool IsButtonClass(string cls) { return cls.Equals("Button",StringComparison.OrdinalIgnoreCase)||cls.StartsWith("WindowsForms10.BUTTON.",StringComparison.OrdinalIgnoreCase)||cls.Equals("TNewButton",StringComparison.OrdinalIgnoreCase)||cls.Equals("TButton",StringComparison.OrdinalIgnoreCase)||cls.Equals("TNewRadioButton",StringComparison.OrdinalIgnoreCase)||cls.Equals("TRadioButton",StringComparison.OrdinalIgnoreCase)||cls.Equals("TNewCheckBox",StringComparison.OrdinalIgnoreCase)||cls.Equals("TCheckBox",StringComparison.OrdinalIgnoreCase); }
    static IntPtr job;
    delegate bool WindowCallback(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback, IntPtr parameter);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    public static IntPtr[] OwnedWindows() {
        int[] members = ProcessIds();
        System.Collections.Generic.List<IntPtr> windows = new System.Collections.Generic.List<IntPtr>();
        EnumWindows(delegate(IntPtr window, IntPtr parameter) { uint process; GetWindowThreadProcessId(window, out process); if(IsWindowVisible(window) && Array.IndexOf(members, (int)process)>=0) windows.Add(window); return true; }, IntPtr.Zero);
        return windows.ToArray();
    }
    const uint TokenAdjustPrivileges = 0x20, TokenQuery = 0x8, Removed = 0x4;
    [StructLayout(LayoutKind.Sequential)] struct Luid { public uint Low; public int High; }
    [StructLayout(LayoutKind.Sequential)] struct TokenPrivileges { public uint Count; public Luid Id; public uint Attributes; }
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr h, int kind, ref uint value, uint size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr h, int kind, IntPtr value, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr h, IntPtr process);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("advapi32.dll", SetLastError=true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern bool LookupPrivilegeValue(string system, string name, out Luid id);
    [DllImport("advapi32.dll", SetLastError=true)] static extern bool AdjustTokenPrivileges(IntPtr token, bool all, ref TokenPrivileges state, uint length, IntPtr previous, IntPtr returned);
    static void Check(bool value) { if(!value) throw new Win32Exception(Marshal.GetLastWin32Error()); }
    public static void Initialize() {
        if(job != IntPtr.Zero) return;
        IntPtr token;
        Check(OpenProcessToken(GetCurrentProcess(), TokenAdjustPrivileges | TokenQuery, out token));
        try {
            foreach(string name in new string[] { "SeShutdownPrivilege", "SeRemoteShutdownPrivilege" }) {
                Luid id; Check(LookupPrivilegeValue(null, name, out id));
                TokenPrivileges privileges = new TokenPrivileges(); privileges.Count=1; privileges.Id=id; privileges.Attributes=Removed;
                Check(AdjustTokenPrivileges(token, false, ref privileges, 0, IntPtr.Zero, IntPtr.Zero));
                int error = Marshal.GetLastWin32Error();
                // ERROR_NOT_ALL_ASSIGNED means this token did not have the privilege to begin with.
                if(error != 0 && error != 1300) throw new Win32Exception(error);
            }
        } finally { CloseHandle(token); }
        IntPtr created = CreateJobObject(IntPtr.Zero, null);
        if(created == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        try {
            uint flags = 0x80; // JOB_OBJECT_UILIMIT_EXITWINDOWS
            Check(SetInformationJobObject(created, 4, ref flags, 4));
            Check(AssignProcessToJobObject(created, GetCurrentProcess()));
            job = created;
        } catch { CloseHandle(created); throw; }
    }
    public static int[] ProcessIds() {
        if(job == IntPtr.Zero) throw new InvalidOperationException("No-reboot job is not initialized");
        int capacity=512;
        while(capacity <= 8192) {
            int size=8+IntPtr.Size*capacity;
            IntPtr buffer=Marshal.AllocHGlobal(size);
            try {
                if(QueryInformationJobObject(job, 3, buffer, (uint)size, IntPtr.Zero)) {
                    int count=Marshal.ReadInt32(buffer, 4); int[] ids=new int[count];
                    for(int i=0;i<count;i++) ids[i]=(int)Marshal.ReadIntPtr(buffer,8+i*IntPtr.Size).ToInt64();
                    return ids;
                }
                int error=Marshal.GetLastWin32Error(); if(error!=234) throw new Win32Exception(error);
            } finally { Marshal.FreeHGlobal(buffer); }
            capacity*=2;
        }
        throw new InvalidOperationException("Installer process tree is too large");
    }
    public static bool ExitWindowsBlocked() {
        IntPtr buffer=Marshal.AllocHGlobal(4);
        try { Check(QueryInformationJobObject(job,4,buffer,4,IntPtr.Zero)); return (Marshal.ReadInt32(buffer)&0x80)!=0; }
        finally { Marshal.FreeHGlobal(buffer); }
    }
}
