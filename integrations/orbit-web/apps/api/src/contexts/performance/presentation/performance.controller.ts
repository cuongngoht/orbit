// PERFORMANCE ROUTES (0.8.2, P7 -- governed by performance.read):
//
//   GET /api/performance?window=7d|30d|90d|all                              company & department overview
//   GET /api/performance/departments/:departmentId?window=7d|30d|90d|all    one department & its members
//   GET /api/performance/employees/:employeeId?window=7d|30d|90d|all        one employee's measures
import { Controller, Get, Inject, Param, Query } from "@nestjs/common";
import type { DepartmentPerformance, EmployeePerformance, OfficePerformance } from "@orbit-web/contracts";
import { ownerActor } from "../../shared/application/commands.js";
import { PerformanceService } from "../application/performance.service.js";

@Controller("performance")
export class PerformanceController {
  constructor(@Inject(PerformanceService) private readonly performance: PerformanceService) {}

  @Get()
  office(@Query("window") window?: string): Promise<OfficePerformance> {
    return this.performance.office(ownerActor(), window);
  }

  @Get("departments/:departmentId")
  department(@Param("departmentId") departmentId: string, @Query("window") window?: string): Promise<DepartmentPerformance> {
    return this.performance.department(ownerActor(), departmentId, window);
  }

  @Get("employees/:employeeId")
  employee(@Param("employeeId") employeeId: string, @Query("window") window?: string): Promise<EmployeePerformance> {
    return this.performance.employee(ownerActor(), employeeId, window);
  }
}
